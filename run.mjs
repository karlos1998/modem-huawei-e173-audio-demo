import { SerialPort } from 'serialport'
import { ReadlineParser } from '@serialport/parser-readline'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { argv, exit, cwd } from 'node:process'

const CTRL_PORT = '/dev/ttyUSB0'
const EVT_PORT = '/dev/ttyUSB2'
const AUDIO_PORT = '/dev/ttyUSB1'
const PHONE = argv[2]
const WAV = argv[3]
if (!PHONE || !WAV) { console.error('użycie: node duplex-call.mjs <NUMER> <WAV_8k_mono_s16>'); exit(1) }

const log = (...a) => console.log(new Date().toISOString(), ...a)
const openPort = path => new SerialPort({ path, baudRate: 115200, autoOpen: true, lock: false })
const waitOpen = p => once(p, 'open')

const at = async (port, cmd, expect = 'OK', timeoutMs = 2000) => {
    const parser = port.parser ?? port.pipe(new ReadlineParser({ delimiter: '\r\n' }))
    port.parser = parser
    const res = new Promise((resolve, reject) => {
        const on = d => {
            const s = String(d)
            if (s.includes(expect)) { parser.off('data', on); resolve(s) }
            if (/ERROR|NO CARRIER|BUSY|NO DIALTONE/i.test(s)) { parser.off('data', on); reject(new Error(s.trim())) }
        }
        parser.on('data', on)
        setTimeout(() => { parser.off('data', on); reject(new Error(`timeout: ${cmd}`)) }, timeoutMs).unref()
    })
    port.write(`${cmd}\r`)
    return res
}

const waitForConnect = (parser, timeoutMs) => new Promise((resolve, reject) => {
    const on = d => {
        const s = String(d)
        log('[EVT]', s)
        if (/^\^CONN:/i.test(s) || /CONNECT/i.test(s) || /^\^CONF:/i.test(s)) { cleanup(); resolve(true) }
        if (/NO CARRIER/i.test(s) || /^\^DISCONN/i.test(s)) { cleanup(); reject(new Error(s.trim())) }
    }
    const cleanup = () => parser.off('data', on)
    parser.on('data', on)
    setTimeout(() => { cleanup(); reject(new Error('timeout waiting CONNECT')) }, timeoutMs).unref()
})

const WAV_RATE = 8000
const WAV_BITS = 16
const BYTES_PER_SEC = WAV_RATE * (WAV_BITS / 8)

const wavHeader = bytes => {
    const b = Buffer.alloc(44)
    b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVE', 8)
    b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
    b.writeUInt32LE(WAV_RATE, 24); b.writeUInt32LE(WAV_RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(WAV_BITS, 34)
    b.write('data', 36); b.writeUInt32LE(bytes, 40)
    return b
}

const fixWavSizes = async (filePath, dataBytes) => {
    const fd = await fs.open(filePath, 'r+')
    const riffSize = Buffer.alloc(4); riffSize.writeUInt32LE(36 + dataBytes)
    const dataSize = Buffer.alloc(4); dataSize.writeUInt32LE(dataBytes)
    await fd.write(riffSize, 0, 4, 4)
    await fd.write(dataSize, 0, 4, 40)
    await fd.close()
}

const startRecorder = async (audioPort, segSec = 5, prefix = 'rec') => {
    let bytesInSeg = 0
    const segBytes = BYTES_PER_SEC * segSec
    let idx = 1
    let filePath = null
    let file = null
    const openNew = async () => {
        filePath = join(cwd(), `${prefix}_${String(idx++).padStart(4, '0')}.wav`)
        file = await fs.open(filePath, 'w')
        await file.write(wavHeader(segBytes))
        bytesInSeg = 0
        log('nagrywam', filePath)
    }
    await openNew()
    const onData = async chunk => {
        let off = 0
        while (off < chunk.length) {
            const need = segBytes - bytesInSeg
            const n = Math.min(need, chunk.length - off)
            await file.write(chunk.subarray(off, off + n))
            bytesInSeg += n
            off += n
            if (bytesInSeg === segBytes) { await file.close(); await openNew() }
        }
    }
    audioPort.on('data', buf => { onData(buf).catch(() => {}) })
    return async () => {
        audioPort.removeAllListeners('data')
        if (file) {
            const total = bytesInSeg
            await file.close()
            if (total !== segBytes) await fixWavSizes(filePath, total)
        }
    }
}

const startPlayer = async (audioPort, wavPath) => {
    const rs = createReadStream(wavPath, { start: 44, highWaterMark: 320 })
    for await (const chunk of rs) {
        await new Promise((res, rej) => audioPort.write(chunk, e => e ? rej(e) : res()))
        await new Promise(r => setTimeout(r, Math.max(1, Math.round(chunk.length / 16))))
    }
}

const pollClccUntilEnd = (ctrl) => {
    const parser = ctrl.parser ?? ctrl.pipe(new ReadlineParser({ delimiter: '\r\n' }))
    ctrl.parser = parser
    let active = true
    const tick = async () => {
        if (!active) return
        const lines = []
        const on = d => lines.push(String(d))
        parser.on('data', on)
        ctrl.write('AT+CLCC\r')
        setTimeout(() => {
            parser.off('data', on)
            const has = lines.some(l => l.startsWith('+CLCC:'))
            if (!has) {
                log('połączenie zakończone (CLCC)')
                active = false
                ctrl.emit('call-ended')
            } else {
                setTimeout(tick, 1500).unref()
            }
        }, 400).unref()
    }
    setTimeout(tick, 1500).unref()
    return () => { active = false }
}

const main = async () => {
    const ctrl = openPort(CTRL_PORT)
    const evt = openPort(EVT_PORT)
    await Promise.all([waitOpen(ctrl), waitOpen(evt)])
    const evtParser = evt.pipe(new ReadlineParser({ delimiter: '\r\n' }))
    const ctrlParser = ctrl.pipe(new ReadlineParser({ delimiter: '\r\n' }))

    await at(ctrl, 'ATH').catch(() => {})
    await at(ctrl, 'ATZ')
    await at(ctrl, 'ATE0')
    await at(ctrl, 'AT+CLIP=1').catch(() => {})

    await at(ctrl, `ATD${PHONE};`)
    await waitForConnect(evtParser, 60000)

    await at(ctrl, 'AT^DDSETEX=2').catch(() => {})
    await at(ctrl, 'AT+CLVL=3').catch(() => {})

    const audio = openPort(AUDIO_PORT)
    await waitOpen(audio)

    const stopRecording = await startRecorder(audio, 5, 'rec')

    let ended = false
    const end = async (reason = 'rozłączono') => {
        if (ended) return
        ended = true
        log(`połączenie zakończone (${reason})`)
        await stopRecording().catch(() => {})
        try { await at(ctrl, 'ATH', 'OK', 2000) } catch {}
        try { audio.close() } catch {}
        try { ctrl.close() } catch {}
        try { evt.close() } catch {}
    }

    evtParser.on('data', d => {
        const s = String(d)
        if (/NO CARRIER/i.test(s) || /^\^DISCONN/i.test(s)) end('EVT').catch(() => {})
    })
    ctrlParser.on('data', d => {
        const s = String(d)
        if (/NO CARRIER/i.test(s)) end('CTRL').catch(() => {})
    })
    const stopPoll = pollClccUntilEnd(ctrl)
    ctrl.once('call-ended', () => { stopPoll(); end('CLCC').catch(() => {}) })

    startPlayer(audio, WAV).catch(e => log('player error:', e?.message || e))
}

main().catch(e => { console.error(e?.message || e); exit(1) })
