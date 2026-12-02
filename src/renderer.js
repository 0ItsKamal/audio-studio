import WaveSurfer from 'https://unpkg.com/wavesurfer.js@7.8.6/dist/wavesurfer.esm.js'
import RegionsPlugin from 'https://unpkg.com/wavesurfer.js@7.8.6/dist/plugins/regions.esm.js'

// ==================== STATE ====================

let audioBuffer = null   // decoded AudioBuffer
let fileBlob = null       // raw file blob for WaveSurfer
let fileName = ''
let duration = 0
let isPlaying = false
let startOffset = 0       // position in source audio (seconds)
let startTime = 0         // Tone.now() when play began

let wavesurfer = null
let regions = null
let player = null         // Tone.GrainPlayer
let highPass = null
let gate = null
let eq = null
let compressor = null
let isSyncing = false     // prevents cursor-sync feedback loop

let loopEnabled = false
let loopStart = 0
let loopEnd = 0
let loopRegionObj = null  // WaveSurfer region visual

let isRecording = false
let mediaRecorder = null
let recordedChunks = []
let recStartTime = 0
let recTimer = null
let recAnalyser = null
let recStream = null

// ==================== HELPERS ====================

function fmt(s) {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function toast(msg) {
  const el = document.getElementById('toast')
  el.textContent = msg
  el.classList.remove('hidden')
  clearTimeout(el._t)
  el._t = setTimeout(() => el.classList.add('hidden'), 2500)
}

function $(id) { return document.getElementById(id) }

// ==================== AUDIO ENGINE ====================

async function initEngine() {
  await Tone.start()

  highPass = new Tone.Filter({ frequency: 20, type: 'highpass' })
  gate = new Tone.Gate({ threshold: -100 })
  eq = new Tone.EQ3({ low: 0, mid: 0, high: 0 })
  compressor = new Tone.Compressor({ threshold: -24, ratio: 3 })

  highPass.connect(gate)
  gate.connect(eq)
  eq.connect(compressor)
  compressor.toDestination()

  Tone.Destination.volume.value = Tone.gainToDb(0.8)
}

async function loadAudio(arrayBuffer, name) {
  if (!highPass) await initEngine()

  fileName = name
  fileBlob = new Blob([arrayBuffer])
  audioBuffer = await Tone.context.rawContext.decodeAudioData(arrayBuffer.slice(0))
  duration = audioBuffer.duration

  setupPlayer()
  setupWaveform()

  // reset controls
  $('speed').value = 100; $('speed-val').textContent = '1.00x'
  $('pitch').value = 0;   $('pitch-val').textContent = '0 st'
  $('bass').value = 0;    $('bass-val').textContent = '0 dB'
  $('treble').value = 0;  $('treble-val').textContent = '0 dB'
  $('noise').value = 0;   $('noise-val').textContent = 'Off'
  $('volume').value = 80;  $('volume-val').textContent = '80%'
  loopEnabled = false; loopStart = 0; loopEnd = 0
  $('btn-loop').classList.remove('active')

  // show editor, hide drop zone
  $('drop-zone').classList.add('hidden')
  $('waveform-container').classList.remove('hidden')
  $('file-name').textContent = name
  $('total-time').textContent = fmt(duration)
  $('current-time').textContent = '0:00'

  // enable buttons
  for (const id of ['btn-play','btn-stop','btn-enhance','btn-export','btn-loop','btn-set-a','btn-set-b','btn-trim','btn-cut'])
    $(id).disabled = false

  startOffset = 0
  showPause(false)
  toast('Loaded ' + name)
}

function setupPlayer() {
  if (player) { try { player.stop() } catch(e){} player.dispose() }
  player = new Tone.GrainPlayer({
    url: new Tone.ToneAudioBuffer(audioBuffer),
    grainSize: 0.1,
    overlap: 0.05,
    loop: false,
  })
  player.connect(highPass)
}

// ==================== WAVEFORM ====================

function setupWaveform() {
  if (wavesurfer) wavesurfer.destroy()

  wavesurfer = WaveSurfer.create({
    container: '#waveform',
    waveColor: '#3b82f6',
    progressColor: '#1d4ed8',
    cursorColor: '#f3f4f6',
    cursorWidth: 2,
    barWidth: 2,
    barGap: 1,
    barRadius: 2,
    height: 'auto',
    normalize: true,
    interact: true,
    hideScrollbar: true,
  })

  regions = wavesurfer.registerPlugin(RegionsPlugin.create())

  wavesurfer.loadBlob(fileBlob)
  wavesurfer.setVolume(0) // muted — Tone.js handles audio

  wavesurfer.on('seeking', (progress) => {
    if (isSyncing) return
    const time = progress * duration
    seek(time)
  })

  wavesurfer.on('interaction', () => {
    // handled by seeking event
  })
}

// ==================== TRANSPORT ====================

function play(offset) {
  if (!player || !audioBuffer) return
  if (offset === undefined) offset = startOffset

  try { player.stop() } catch(e){}
  startOffset = Math.max(0, Math.min(offset, duration))
  startTime = Tone.now()
  player.start(undefined, startOffset)
  isPlaying = true
  showPause(true)
  requestAnimationFrame(updateCursor)
}

function pause() {
  if (!isPlaying) return
  startOffset = getCurrentTime()
  try { player.stop() } catch(e){}
  isPlaying = false
  showPause(false)
}

function stop() {
  pause()
  startOffset = 0
  syncWavesurfer(0)
  $('current-time').textContent = '0:00'
}

function seek(time) {
  const wasPlaying = isPlaying
  if (wasPlaying) { try { player.stop() } catch(e){} isPlaying = false }
  startOffset = Math.max(0, Math.min(time, duration))
  syncWavesurfer(startOffset)
  $('current-time').textContent = fmt(startOffset)
  if (wasPlaying) play(startOffset)
}

function togglePlay() {
  if (isPlaying) pause()
  else play()
}

function getCurrentTime() {
  if (!isPlaying) return startOffset
  const elapsed = Tone.now() - startTime
  const rate = player ? player.playbackRate : 1
  return Math.min(startOffset + elapsed * rate, duration)
}

function showPause(show) {
  $('icon-play').classList.toggle('hidden', show)
  $('icon-pause').classList.toggle('hidden', !show)
}

function syncWavesurfer(time) {
  if (!wavesurfer || duration <= 0) return
  isSyncing = true
  wavesurfer.seekTo(Math.min(time / duration, 1))
  isSyncing = false
}

function updateCursor() {
  if (!isPlaying) return
  const time = getCurrentTime()

  // loop
  if (loopEnabled && loopEnd > loopStart && time >= loopEnd) {
    seek(loopStart)
    return
  }
  // end of track
  if (time >= duration) { stop(); return }

  syncWavesurfer(time)
  $('current-time').textContent = fmt(time)
  requestAnimationFrame(updateCursor)
}

// ==================== EFFECTS CONTROL ====================

function setSpeed(val) {
  const rate = val / 100
  if (player) {
    if (isPlaying) { startOffset = getCurrentTime(); startTime = Tone.now() }
    player.playbackRate = rate
  }
  $('speed-val').textContent = rate.toFixed(2) + 'x'
}

function setPitch(val) {
  if (player) player.detune = val * 100
  const sign = val > 0 ? '+' : ''
  $('pitch-val').textContent = sign + parseFloat(val).toFixed(1) + ' st'
}

function setBass(val) {
  if (eq) eq.low.value = parseFloat(val)
  const sign = val > 0 ? '+' : ''
  $('bass-val').textContent = sign + parseFloat(val).toFixed(1) + ' dB'
}

function setTreble(val) {
  if (eq) eq.high.value = parseFloat(val)
  const sign = val > 0 ? '+' : ''
  $('treble-val').textContent = sign + parseFloat(val).toFixed(1) + ' dB'
}

function setNoise(val) {
  const v = parseInt(val)
  if (gate) gate.threshold = -100 + v * 0.8
  if (highPass) highPass.frequency.value = 20 + v * 1.8
  $('noise-val').textContent = v === 0 ? 'Off' : v + '%'
}

function setVolume(val) {
  Tone.Destination.volume.value = val == 0 ? -Infinity : Tone.gainToDb(val / 100)
  $('volume-val').textContent = val + '%'
}

// ==================== LOOP ====================

function toggleLoop() {
  loopEnabled = !loopEnabled
  $('btn-loop').classList.toggle('active', loopEnabled)
  if (!loopEnabled && loopRegionObj) { loopRegionObj.remove(); loopRegionObj = null }
  if (loopEnabled && loopEnd > loopStart) drawLoopRegion()
}

function setA() {
  loopStart = getCurrentTime()
  if (loopEnd <= loopStart) loopEnd = duration
  if (loopEnabled) drawLoopRegion()
  toast('A set at ' + fmt(loopStart))
}

function setB() {
  loopEnd = getCurrentTime()
  if (loopStart >= loopEnd) loopStart = 0
  if (loopEnabled) drawLoopRegion()
  toast('B set at ' + fmt(loopEnd))
}

function drawLoopRegion() {
  if (loopRegionObj) loopRegionObj.remove()
  if (!regions || loopEnd <= loopStart) return
  loopRegionObj = regions.addRegion({
    start: loopStart,
    end: loopEnd,
    color: 'rgba(59,130,246,0.15)',
    drag: true,
    resize: true,
  })
  loopRegionObj.on('update-end', () => {
    loopStart = loopRegionObj.start
    loopEnd = loopRegionObj.end
  })
}

// ==================== EDITING (TRIM / CUT) ====================

function getSelection() {
  if (!regions) return null
  const all = regions.getRegions()
  const sel = all.find(r => r !== loopRegionObj)
  if (sel) return { start: sel.start, end: sel.end }
  if (loopEnabled && loopEnd > loopStart) return { start: loopStart, end: loopEnd }
  return null
}

function trimToSelection() {
  const sel = getSelection()
  if (!sel || !audioBuffer) { toast('Select a region first'); return }
  const startSamp = Math.floor(sel.start * audioBuffer.sampleRate)
  const endSamp = Math.min(Math.floor(sel.end * audioBuffer.sampleRate), audioBuffer.length)
  const len = endSamp - startSamp
  if (len <= 0) return

  const nb = new AudioBuffer({ numberOfChannels: audioBuffer.numberOfChannels, length: len, sampleRate: audioBuffer.sampleRate })
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    nb.getChannelData(ch).set(audioBuffer.getChannelData(ch).subarray(startSamp, endSamp))
  }
  replaceBuffer(nb)
  toast('Trimmed')
}

function cutSelection() {
  const sel = getSelection()
  if (!sel || !audioBuffer) { toast('Select a region first'); return }
  const startSamp = Math.floor(sel.start * audioBuffer.sampleRate)
  const endSamp = Math.min(Math.floor(sel.end * audioBuffer.sampleRate), audioBuffer.length)
  const len = audioBuffer.length - (endSamp - startSamp)
  if (len <= 0) return

  const nb = new AudioBuffer({ numberOfChannels: audioBuffer.numberOfChannels, length: len, sampleRate: audioBuffer.sampleRate })
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const src = audioBuffer.getChannelData(ch)
    const dst = nb.getChannelData(ch)
    dst.set(src.subarray(0, startSamp))
    dst.set(src.subarray(endSamp), startSamp)
  }
  replaceBuffer(nb)
  toast('Cut selection removed')
}

function replaceBuffer(nb) {
  pause()
  audioBuffer = nb
  duration = nb.duration
  fileBlob = audioBufferToWavBlob(nb)
  setupPlayer()

  // apply current settings
  setSpeed($('speed').value)
  setPitch($('pitch').value)

  // reload waveform
  if (wavesurfer) wavesurfer.destroy()
  setupWaveform()
  startOffset = 0
  loopStart = 0; loopEnd = 0; loopEnabled = false
  $('btn-loop').classList.remove('active')
  $('total-time').textContent = fmt(duration)
  $('current-time').textContent = '0:00'
}

// ==================== RECORDER ====================

async function startRecording() {
  try {
    recStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    })
  } catch (e) {
    toast('Microphone access denied')
    return
  }

  recordedChunks = []
  mediaRecorder = new MediaRecorder(recStream, { mimeType: 'audio/webm;codecs=opus' })
  mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedChunks.push(e.data) }
  mediaRecorder.onstop = async () => {
    recStream.getTracks().forEach(t => t.stop())
    const blob = new Blob(recordedChunks, { type: 'audio/webm' })
    const ab = await blob.arrayBuffer()
    await loadAudio(ab, 'Recording.webm')
    $('recorder-panel').classList.add('hidden')
  }

  // level meter
  const actx = new AudioContext()
  const src = actx.createMediaStreamSource(recStream)
  recAnalyser = actx.createAnalyser()
  recAnalyser.fftSize = 256
  src.connect(recAnalyser)

  mediaRecorder.start(100)
  isRecording = true
  recStartTime = Date.now()
  $('recorder-panel').classList.remove('hidden')
  $('rec-time').textContent = '0:00'
  recTimer = setInterval(updateRecorder, 100)
}

function updateRecorder() {
  const elapsed = (Date.now() - recStartTime) / 1000
  $('rec-time').textContent = fmt(elapsed)

  // draw levels
  if (recAnalyser) {
    const data = new Uint8Array(recAnalyser.frequencyBinCount)
    recAnalyser.getByteTimeDomainData(data)
    const canvas = $('rec-levels')
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.strokeStyle = '#3b82f6'
    ctx.lineWidth = 2
    ctx.beginPath()
    const step = canvas.width / data.length
    for (let i = 0; i < data.length; i++) {
      const y = (data[i] / 128.0) * (canvas.height / 2)
      i === 0 ? ctx.moveTo(0, y) : ctx.lineTo(i * step, y)
    }
    ctx.stroke()
  }
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  isRecording = false
  clearInterval(recTimer)
}

function cancelRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.ondataavailable = null
    mediaRecorder.onstop = () => { recStream.getTracks().forEach(t => t.stop()) }
    mediaRecorder.stop()
  }
  isRecording = false
  clearInterval(recTimer)
  $('recorder-panel').classList.add('hidden')
}

// ==================== EXPORT ====================

const wavQualities = [
  { label: '16-bit PCM (CD quality)', value: '16', bps: 2 },
  { label: '24-bit PCM (Studio quality)', value: '24', bps: 3 },
]
const mp3Qualities = [
  { label: '128 kbps (Small file)', value: '128' },
  { label: '192 kbps (Recommended)', value: '192' },
  { label: '256 kbps (High quality)', value: '256' },
  { label: '320 kbps (Maximum)', value: '320' },
]

function showExportModal() {
  if (!audioBuffer) return
  $('export-modal').classList.remove('hidden')
  updateQualityOptions()
}

function updateQualityOptions() {
  const fmt = document.querySelector('input[name="fmt"]:checked').value
  const sel = $('export-quality')
  sel.innerHTML = ''
  const opts = fmt === 'wav' ? wavQualities : mp3Qualities
  opts.forEach(o => {
    const opt = document.createElement('option')
    opt.value = o.value
    opt.textContent = o.label
    sel.appendChild(opt)
  })
  if (fmt === 'mp3') sel.value = '192'
  updateEstimatedSize()
}

function updateEstimatedSize() {
  const fmt = document.querySelector('input[name="fmt"]:checked').value
  const q = $('export-quality').value
  let bytes
  if (fmt === 'wav') {
    const bps = q === '24' ? 3 : 2
    bytes = duration * audioBuffer.sampleRate * audioBuffer.numberOfChannels * bps + 44
  } else {
    bytes = (parseInt(q) * 1000 / 8) * duration
  }
  const mb = bytes / (1024 * 1024)
  $('estimated-size').textContent = mb < 1 ? `~${Math.round(bytes / 1024)} KB` : `~${mb.toFixed(1)} MB`
}

async function doExport() {
  const fmt = document.querySelector('input[name="fmt"]:checked').value
  const quality = parseInt($('export-quality').value)
  toast('Rendering audio…')
  $('export-modal').classList.add('hidden')

  try {
    const rendered = await renderOffline()
    let data
    if (fmt === 'wav') {
      data = encodeWAV(rendered, quality === 24 ? 24 : 16)
    } else {
      data = encodeMP3(rendered, quality)
    }
    const ext = fmt
    const base = fileName.replace(/\.[^.]+$/, '') || 'recording'
    const saved = await window.api.saveFile(data, `${base}_edited.${ext}`)
    if (saved) toast('Exported successfully!')
  } catch (e) {
    console.error('Export failed:', e)
    toast('Export failed: ' + e.message)
  }
}

async function renderOffline() {
  const speed = player ? player.playbackRate : 1
  const pitchCents = player ? player.detune : 0
  const dur = duration / speed + 0.5

  const rendered = await Tone.Offline(({ transport }) => {
    const buf = new Tone.ToneAudioBuffer(audioBuffer)
    const p = new Tone.GrainPlayer({ url: buf, grainSize: 0.1, overlap: 0.05, playbackRate: speed })
    p.detune = pitchCents

    const hp = new Tone.Filter({ frequency: highPass ? highPass.frequency.value : 20, type: 'highpass' })
    const e = new Tone.EQ3({ low: eq ? eq.low.value : 0, mid: 0, high: eq ? eq.high.value : 0 })
    const c = new Tone.Compressor({ threshold: compressor ? compressor.threshold.value : -24, ratio: compressor ? compressor.ratio.value : 3 })

    p.chain(hp, e, c, Tone.getDestination())
    p.start(0)
  }, dur, audioBuffer.numberOfChannels, audioBuffer.sampleRate)

  return rendered
}

function encodeWAV(toneBuffer, bitDepth) {
  const ab = toneBuffer.get()
  const numCh = ab.numberOfChannels
  const sr = ab.sampleRate
  const bps = bitDepth / 8
  const channels = []
  for (let i = 0; i < numCh; i++) channels.push(ab.getChannelData(i))

  const samples = ab.length
  const dataLen = samples * numCh * bps
  const buf = new ArrayBuffer(44 + dataLen)
  const v = new DataView(buf)

  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  writeStr(0, 'RIFF')
  v.setUint32(4, 36 + dataLen, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, numCh, true)
  v.setUint32(24, sr, true)
  v.setUint32(28, sr * numCh * bps, true)
  v.setUint16(32, numCh * bps, true)
  v.setUint16(34, bitDepth, true)
  writeStr(36, 'data')
  v.setUint32(40, dataLen, true)

  let off = 44
  const max16 = 0x7FFF
  const max24 = 0x7FFFFF
  for (let i = 0; i < samples; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      const s = Math.max(-1, Math.min(1, channels[ch][i]))
      if (bitDepth === 16) {
        v.setInt16(off, s * max16, true)
        off += 2
      } else {
        const val = Math.round(s * max24)
        v.setUint8(off, val & 0xFF)
        v.setUint8(off + 1, (val >> 8) & 0xFF)
        v.setUint8(off + 2, (val >> 16) & 0xFF)
        off += 3
      }
    }
  }
  return new Uint8Array(buf)
}

function encodeMP3(toneBuffer, bitrate) {
  const ab = toneBuffer.get()
  const numCh = ab.numberOfChannels
  const sr = ab.sampleRate
  const encoder = new lamejs.Mp3Encoder(numCh, sr, bitrate)

  const left = floatTo16(ab.getChannelData(0))
  const right = numCh > 1 ? floatTo16(ab.getChannelData(1)) : left

  const blockSize = 1152
  const parts = []
  for (let i = 0; i < left.length; i += blockSize) {
    const lc = left.subarray(i, i + blockSize)
    const rc = right.subarray(i, i + blockSize)
    const mp3buf = encoder.encodeBuffer(lc, rc)
    if (mp3buf.length > 0) parts.push(new Uint8Array(mp3buf))
  }
  const tail = encoder.flush()
  if (tail.length > 0) parts.push(new Uint8Array(tail))

  const total = parts.reduce((a, b) => a + b.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const p of parts) { result.set(p, offset); offset += p.length }
  return result
}

function floatTo16(float32) {
  const int16 = new Int16Array(float32.length)
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]))
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF
  }
  return int16
}

function audioBufferToWavBlob(ab) {
  // quick WAV blob for WaveSurfer display reload
  const numCh = ab.numberOfChannels, sr = ab.sampleRate, samples = ab.length
  const dataLen = samples * numCh * 2
  const buf = new ArrayBuffer(44 + dataLen)
  const v = new DataView(buf)
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  w(0,'RIFF'); v.setUint32(4,36+dataLen,true); w(8,'WAVE'); w(12,'fmt ')
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,numCh,true)
  v.setUint32(24,sr,true); v.setUint32(28,sr*numCh*2,true); v.setUint16(32,numCh*2,true)
  v.setUint16(34,16,true); w(36,'data'); v.setUint32(40,dataLen,true)
  let off = 44
  for (let i = 0; i < samples; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      const s = Math.max(-1, Math.min(1, ab.getChannelData(ch)[i]))
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true); off += 2
    }
  }
  return new Blob([buf], { type: 'audio/wav' })
}

// ==================== VOICE ENHANCER ====================

function enhanceVoice() {
  if (!audioBuffer) return
  // Noise reduction up
  $('noise').value = 65; setNoise(65)
  // Cut low rumble, boost clarity
  $('bass').value = -2; setBass(-2)
  $('treble').value = 4; setTreble(4)
  // Tighter compression for voice
  if (compressor) {
    compressor.threshold.value = -20
    compressor.ratio.value = 5
    compressor.attack.value = 0.003
    compressor.release.value = 0.2
  }
  toast('Voice enhancement applied')
}

// ==================== DRAG AND DROP ====================

function setupDragDrop() {
  const zone = $('drop-zone')
  const area = $('waveform-area')

  for (const el of [zone, area]) {
    el.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over') })
    el.addEventListener('dragleave', () => zone.classList.remove('drag-over'))
    el.addEventListener('drop', async e => {
      e.preventDefault()
      zone.classList.remove('drag-over')
      const file = e.dataTransfer.files[0]
      if (file && file.type.startsWith('audio/')) {
        const ab = await file.arrayBuffer()
        await loadAudio(ab, file.name)
      } else if (file) {
        // try loading anyway — the decoder will reject bad formats
        try {
          const ab = await file.arrayBuffer()
          await loadAudio(ab, file.name)
        } catch { toast('Unsupported file format') }
      }
    })
  }

  zone.addEventListener('click', openFile)
}

// ==================== KEYBOARD SHORTCUTS ====================

function setupKeyboard() {
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return
    if (e.code === 'Space') { e.preventDefault(); togglePlay() }
  })
}

// ==================== WIRE UP ====================

async function openFile() {
  const result = await window.api.openFile()
  if (!result) return
  await loadAudio(result.buffer, result.name)
}

function init() {
  // toolbar
  $('btn-open').addEventListener('click', openFile)
  $('btn-record').addEventListener('click', () => { if (!isRecording) startRecording() })
  $('btn-enhance').addEventListener('click', enhanceVoice)
  $('btn-export').addEventListener('click', showExportModal)

  // transport
  $('btn-play').addEventListener('click', togglePlay)
  $('btn-stop').addEventListener('click', stop)

  // sliders
  $('speed').addEventListener('input', e => setSpeed(e.target.value))
  $('pitch').addEventListener('input', e => setPitch(e.target.value))
  $('bass').addEventListener('input', e => setBass(e.target.value))
  $('treble').addEventListener('input', e => setTreble(e.target.value))
  $('noise').addEventListener('input', e => setNoise(e.target.value))
  $('volume').addEventListener('input', e => setVolume(e.target.value))

  // double-click resets slider
  for (const id of ['speed','pitch','bass','treble','noise']) {
    $(id).addEventListener('dblclick', () => {
      const el = $(id)
      const def = id === 'speed' ? 100 : id === 'noise' ? 0 : 0
      el.value = def
      el.dispatchEvent(new Event('input'))
    })
  }

  // loop
  $('btn-loop').addEventListener('click', toggleLoop)
  $('btn-set-a').addEventListener('click', setA)
  $('btn-set-b').addEventListener('click', setB)

  // edit
  $('btn-trim').addEventListener('click', trimToSelection)
  $('btn-cut').addEventListener('click', cutSelection)

  // recorder
  $('btn-rec-stop').addEventListener('click', stopRecording)
  $('btn-rec-cancel').addEventListener('click', cancelRecording)

  // export modal
  document.querySelectorAll('input[name="fmt"]').forEach(r => {
    r.addEventListener('change', () => { updateQualityOptions() })
  })
  $('export-quality').addEventListener('change', updateEstimatedSize)
  $('btn-export-go').addEventListener('click', doExport)
  $('btn-export-cancel').addEventListener('click', () => $('export-modal').classList.add('hidden'))

  // menu commands from main process
  window.api.onMenu(action => {
    if (action === 'open') openFile()
    if (action === 'record') { if (!isRecording) startRecording() }
    if (action === 'export') showExportModal()
    if (action === 'trim') trimToSelection()
    if (action === 'cut') cutSelection()
    if (action === 'enhance') enhanceVoice()
  })

  setupDragDrop()
  setupKeyboard()
}

init()
