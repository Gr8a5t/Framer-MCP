import {
  AudioLines,
  Check,
  Copy,
  Download,
  FileArchive,
  Film,
  Globe,
  Layers,
  Music,
  Play,
  RefreshCw,
  Sparkles,
  Subtitles,
  Upload,
  Wand2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatDuration, formatErrorMessage } from '../lib/format'
import {
  analyzeAudioTrack,
  fetchFileFromUrl,
  generateFluxImage,
  getImageGenStatus,
  getTunnelStatus,
  getVoiceStatus,
  listHyperframesProjects,
  listStagedAssets,
  listStudioProjects,
  previewStudioProject,
  renderStudioAudio,
  renderStudioVideo,
  saveElevenlabsKey,
  saveNvidiaKey,
  stageFilesToMcp,
  startTunnel,
  stopTunnel,
} from '../lib/studioApi'
import type {
  GeneratedImageInfo,
  HyperframesProjectInfo,
  HyperframesRenderJobInfo,
  ImageGenStatus,
  MusicFlowSummary,
  StagedAssetInfo,
  StudioProjectSummary,
  TunnelStatus,
  VoiceStatus,
} from '../types/media'

interface ClaudeStudioPanelProps {
  isBusy: boolean
  onSendProjectToEditor: (zipFile: File, audioFile?: File) => void
}

const STARTER_PROMPT = `You are connected to Framer + Lemo-Opuscar MCP!
Let's create a motion-design video ad synced to music flow, sound effects, and voiceover:
1. Check framer_get_staged_media (if I sent frames/audio from Framer) or call lemo_list_styles + lemo_read_guide to pick a visual style.
2. Call lemo_analyze_music_flow on the music/track so you can visually SEE the beat grid, drops, silences, and energy sections in the spectrogram image.
3. Save the ad project under lemo-opuscar/films/<project_id>/ via lemo_save_ad_project (TREATMENT.md, timeline.js, index.html, main.js, lines.json, music/score.py, mix.py). If I uploaded PNG/JPG/SVG/logo/font assets in the Project Assets card, call framer_get_staged_media to see them, then lemo_import_staged_asset to copy them into the project.
4. Run lemo_generate_voiceover + lemo_render_audio_mix + lemo_preview_ad_frames to inspect the audio spectrogram and visual contact sheet.
5. Call lemo_render_ad_to_framer so I can preview and download the finished .mp4, .wav, .srt, and frames .zip directly in Framer!`

export function ClaudeStudioPanel({
  isBusy,
  onSendProjectToEditor,
}: ClaudeStudioPanelProps) {
  const [projects, setProjects] = useState<StudioProjectSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isLoadingProjects, setIsLoadingProjects] = useState(true)
  const [studioAction, setStudioAction] = useState<string | null>(null)
  const [studioError, setStudioError] = useState<string | null>(null)
  const [studioNotice, setStudioNotice] = useState<string | null>(null)

  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null)
  const [customPublicOrigin, setCustomPublicOrigin] = useState<string>(() => {
    try {
      return localStorage.getItem('framer_public_mcp_origin') ?? ''
    } catch {
      return ''
    }
  })
  const [copiedField, setCopiedField] = useState<string | null>(null)

  const [standaloneFlow, setStandaloneFlow] = useState<MusicFlowSummary | null>(
    null,
  )
  const [flowCacheStamp, setFlowCacheStamp] = useState(1)
  const [isAnalyzingAudio, setIsAnalyzingAudio] = useState(false)
  const [audioAnalyzeError, setAudioAnalyzeError] = useState<string | null>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)

  const [stagedAssets, setStagedAssets] = useState<StagedAssetInfo[]>([])
  const [isUploadingAssets, setIsUploadingAssets] = useState(false)
  const [assetError, setAssetError] = useState<string | null>(null)
  const assetInputRef = useRef<HTMLInputElement>(null)

  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null)
  const [elevenlabsKeyInput, setElevenlabsKeyInput] = useState('')
  const [isSavingKey, setIsSavingKey] = useState(false)
  const [voiceKeyError, setVoiceKeyError] = useState<string | null>(null)
  const [hfProjects, setHfProjects] = useState<HyperframesProjectInfo[]>([])
  const [hfJobs, setHfJobs] = useState<HyperframesRenderJobInfo[]>([])
  const [imageGenStatus, setImageGenStatus] = useState<ImageGenStatus | null>(null)
  const [nvidiaKeyInput, setNvidiaKeyInput] = useState('')
  const [isSavingNvidiaKey, setIsSavingNvidiaKey] = useState(false)
  const [imagePrompt, setImagePrompt] = useState('')
  const [isGeneratingImage, setIsGeneratingImage] = useState(false)
  const [imageGenError, setImageGenError] = useState<string | null>(null)
  const [generatedImage, setGeneratedImage] = useState<GeneratedImageInfo | null>(null)

  const refreshProjects = useCallback(async (quiet = false) => {
    if (!quiet) setIsLoadingProjects(true)
    try {
      const [list, hf] = await Promise.all([
        listStudioProjects(),
        listHyperframesProjects().catch(() => ({ projects: [], jobs: [] })),
      ])
      setProjects(list)
      setHfProjects(hf.projects)
      setHfJobs(hf.jobs)
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev
        return list[0]?.id ?? null
      })
      setFlowCacheStamp((n) => n + 1)
    } catch (error) {
      if (!quiet) {
        setStudioError(
          formatErrorMessage(error, 'Could not load Lemo-Opuscar ad projects.'),
        )
      }
    } finally {
      setIsLoadingProjects(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    const loadInitial = async () => {
      try {
        const list = await listStudioProjects()
        if (!active) return
        setProjects(list)
        setSelectedId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev
          return list[0]?.id ?? null
        })
      } catch {
        // user can retry via Refresh button
      } finally {
        if (active) setIsLoadingProjects(false)
      }
    }
    void loadInitial()
    void getTunnelStatus()
      .then((status) => {
        if (active) setTunnel(status)
      })
      .catch(() => null)
    void listStagedAssets()
      .then((assets) => {
        if (active) setStagedAssets(assets)
      })
      .catch(() => null)
    void getVoiceStatus()
      .then((status) => {
        if (active) setVoiceStatus(status)
      })
      .catch(() => null)
    void listHyperframesProjects()
      .then((hf) => {
        if (active) {
          setHfProjects(hf.projects)
          setHfJobs(hf.jobs)
        }
      })
      .catch(() => null)
    void getImageGenStatus()
      .then((st) => {
        if (active) setImageGenStatus(st)
      })
      .catch(() => null)
    const timer = window.setInterval(() => {
      void refreshProjects(true)
    }, 8000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [refreshProjects])

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? projects[0] ?? null,
    [projects, selectedId],
  )

  const effectiveOrigin = useMemo(() => {
    const cleanedCustom = customPublicOrigin.trim().replace(/\/+$/, '')
    if (cleanedCustom) return cleanedCustom
    if (tunnel?.publicUrl) return tunnel.publicUrl.replace(/\/+$/, '')
    return window.location.origin
  }, [customPublicOrigin, tunnel])

  const mcpUrl = `${effectiveOrigin}/mcp`
  const sseUrl = `${effectiveOrigin}/sse`
  const isHttpsConnector = mcpUrl.startsWith('https://')

  const handleCustomOriginChange = (val: string) => {
    setCustomPublicOrigin(val)
    try {
      localStorage.setItem('framer_public_mcp_origin', val)
    } catch {
      // ignore storage errors
    }
  }

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(key)
      window.setTimeout(() => setCopiedField(null), 1800)
    } catch {
      setStudioError('Clipboard copy failed — copy the text manually.')
    }
  }

  const handleToggleTunnel = async () => {
    setStudioError(null)
    try {
      const next = tunnel?.active ? await stopTunnel() : await startTunnel()
      setTunnel(next)
      if (next.error) setStudioError(next.error)
    } catch (error) {
      setStudioError(formatErrorMessage(error, 'Could not manage tunnel.'))
    }
  }

  const handleUploadAssets = async (files: File[]) => {
    if (files.length === 0) return
    setAssetError(null)
    setIsUploadingAssets(true)
    try {
      const res = await stageFilesToMcp(files)
      const refreshed = await listStagedAssets()
      setStagedAssets(refreshed)
      setStudioNotice(
        `Staged ${res.assets.length} asset(s): ${res.assets.map((a) => a.name).join(', ')}. Ask Claude Web to call framer_get_staged_media, then lemo_import_staged_asset to copy them into the ad project.`,
      )
    } catch (error) {
      setAssetError(formatErrorMessage(error, 'Could not stage assets.'))
    } finally {
      setIsUploadingAssets(false)
    }
  }

  const handleSaveElevenlabsKey = async () => {
    const key = elevenlabsKeyInput.trim()
    if (!key) return
    setVoiceKeyError(null)
    setIsSavingKey(true)
    try {
      await saveElevenlabsKey(key)
      setElevenlabsKeyInput('')
      setVoiceStatus(await getVoiceStatus())
      setStudioNotice(
        'ElevenLabs API key saved on the server. Ask Claude to try the voiceover again.',
      )
    } catch (error) {
      setVoiceKeyError(formatErrorMessage(error, 'Could not save ElevenLabs key.'))
    } finally {
      setIsSavingKey(false)
    }
  }

  const handleSaveNvidiaKey = async () => {
    const key = nvidiaKeyInput.trim()
    if (!key) return
    setImageGenError(null)
    setIsSavingNvidiaKey(true)
    try {
      await saveNvidiaKey(key)
      setNvidiaKeyInput('')
      setImageGenStatus(await getImageGenStatus())
      setStudioNotice('NVIDIA API key saved on the server for Flux image generation.')
    } catch (error) {
      setImageGenError(formatErrorMessage(error, 'Could not save NVIDIA API key.'))
    } finally {
      setIsSavingNvidiaKey(false)
    }
  }

  const handleGenerateImage = async () => {
    const prompt = imagePrompt.trim()
    if (!prompt) return
    setImageGenError(null)
    setIsGeneratingImage(true)
    try {
      const img = await generateFluxImage({ prompt, width: 1024, height: 1024, steps: 28 })
      setGeneratedImage(img)
      setStagedAssets(await listStagedAssets())
      setStudioNotice(
        `Generated "${img.filename}" and staged it for Claude (framer_get_staged_media / lemo_import_staged_asset / hf_upload_asset).`,
      )
    } catch (error) {
      setImageGenError(formatErrorMessage(error, 'Image generation failed.'))
    } finally {
      setIsGeneratingImage(false)
    }
  }

  const handleAnalyzeStandaloneAudio = async (file: File) => {    setAudioAnalyzeError(null)
    setIsAnalyzingAudio(true)
    try {
      const res = await analyzeAudioTrack(file)
      setStandaloneFlow(res.summary)
      setFlowCacheStamp((n) => n + 1)
    } catch (error) {
      setAudioAnalyzeError(
        formatErrorMessage(error, 'Could not analyze audio flow.'),
      )
    } finally {
      setIsAnalyzingAudio(false)
    }
  }

  const runProjectAction = async (
    label: string,
    fn: () => Promise<StudioProjectSummary | null>,
  ) => {
    if (!selectedProject) return
    setStudioError(null)
    setStudioNotice(null)
    setStudioAction(label)
    try {
      const updated = await fn()
      await refreshProjects(true)
      if (updated) setSelectedId(updated.id)
      setStudioNotice(`${label} completed for "${selectedProject.id}".`)
    } catch (error) {
      setStudioError(formatErrorMessage(error, `${label} failed.`))
    } finally {
      setStudioAction(null)
    }
  }

  const handleSendToFramesEditor = async () => {
    if (!selectedProject) return
    if (!selectedProject.framesZipUrl) {
      setStudioError(
        'Render the Full Ad (.mp4 + .zip) first so a frames .zip is available.',
      )
      return
    }
    setStudioAction('Loading project into Frames → Video editor…')
    setStudioError(null)
    try {
      const zipFile = await fetchFileFromUrl(
        selectedProject.framesZipUrl,
        `${selectedProject.id}_frames.zip`,
      )
      let audioFile: File | undefined
      if (selectedProject.audioMixUrl) {
        audioFile = await fetchFileFromUrl(
          selectedProject.audioMixUrl,
          `${selectedProject.id}_mix.wav`,
        )
      }
      onSendProjectToEditor(zipFile, audioFile)
    } catch (error) {
      setStudioError(
        formatErrorMessage(error, 'Could not transfer frames to editor.'),
      )
    } finally {
      setStudioAction(null)
    }
  }

  const activeFlow = standaloneFlow ?? selectedProject?.flowSummary ?? null

  return (
    <div className="panel-stack">
      <div className="panel-grid">
        <section className="studio-card">
          <div className="card-header">
            <div className="card-heading-group">
              <span className="step-badge">1</span>
              <div>
                <h2 className="card-title">Claude Web Custom Connector (MCP)</h2>
                <p className="card-subtitle">
                  Connect Framer + Lemo-Opuscar directly inside claude.ai Web.
                </p>
              </div>
            </div>
            <span className="status-pill is-ready">
              <span className="status-dot is-success" />
              MCP Ready
            </span>
          </div>

          <div className="controls-stack">
            <div className="control-group">
              <label htmlFor="mcp-public-origin" className="control-label">
                Public HTTPS Tunnel URL (for Claude Web)
              </label>
              <div className="inline-input-row">
                <input
                  id="mcp-public-origin"
                  type="url"
                  className="text-input-wide"
                  placeholder="https://your-tunnel.trycloudflare.com (optional if local)"
                  value={customPublicOrigin}
                  onChange={(e) => handleCustomOriginChange(e.target.value)}
                />
                {tunnel?.availableProvider ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleToggleTunnel()}
                  >
                    <Globe size={14} />
                    {tunnel.active ? 'Stop Tunnel' : `Start ${tunnel.availableProvider}`}
                  </button>
                ) : null}
              </div>
              <p className="control-hint">
                Claude Web requires an HTTPS URL. Run{' '}
                <code>
                  cloudflared tunnel --url http://localhost:{window.location.port || '5173'}
                </code>{' '}
                (or <code>ngrok http {window.location.port || '5173'}</code>) and paste
                the <code>https://…</code> origin above.
              </p>
            </div>

            <div className="connector-url-box">
              <div className="connector-url-row">
                <span className="inline-label">Connector URL (Streamable HTTP)</span>
                <div className="connector-copy-group">
                  <code className="connector-code">{mcpUrl}</code>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleCopy('mcp', mcpUrl)}
                  >
                    {copiedField === 'mcp' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedField === 'mcp' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <div className="connector-url-row">
                <span className="inline-label">SSE Fallback URL</span>
                <div className="connector-copy-group">
                  <code className="connector-code">{sseUrl}</code>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void handleCopy('sse', sseUrl)}
                  >
                    {copiedField === 'sse' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedField === 'sse' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>

            {!isHttpsConnector ? (
              <div className="alert-banner is-warning">
                Currently showing local HTTP ({mcpUrl}). Paste your{' '}
                <code>https://…</code> tunnel origin above before adding to Claude.ai
                Connectors.
              </div>
            ) : (
              <div className="alert-banner is-info">
                <Sparkles size={15} />
                Ready for Claude Web: go to{' '}
                <strong>claude.ai → Settings → Connectors → Add custom connector</strong>{' '}
                and paste <code>{mcpUrl}</code>.
              </div>
            )}

            <div className="inline-input-row">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleCopy('prompt', STARTER_PROMPT)}
              >
                {copiedField === 'prompt' ? <Check size={16} /> : <Wand2 size={16} />}
                {copiedField === 'prompt'
                  ? 'Starter Prompt Copied!'
                  : 'Copy Starter Prompt for Claude Web'}
              </button>
            </div>
          </div>
        </section>

        <section className="studio-card">
          <div className="card-header">
            <div className="card-heading-group">
              <span className="step-badge">2</span>
              <div>
                <h2 className="card-title">Music Flow Visual Analyzer</h2>
                <p className="card-subtitle">
                  Convert any song or video into a Beat Grid + Spectrogram Image Claude can
                  see.
                </p>
              </div>
            </div>
          </div>

          <div className="controls-stack">
            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.flac,.mp4,.mov,.webm"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void handleAnalyzeStandaloneAudio(f)
                e.currentTarget.value = ''
              }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={isAnalyzingAudio || isBusy}
              onClick={() => audioInputRef.current?.click()}
            >
              <Upload size={17} />
              {isAnalyzingAudio
                ? 'Analyzing BPM, Beats & Energy Flow…'
                : 'Analyze Audio / Video Track (.mp3, .wav, .mp4)'}
            </button>

            {audioAnalyzeError ? (
              <div className="alert-banner is-error">{audioAnalyzeError}</div>
            ) : null}

            {activeFlow ? (
              <div className="flow-mini-summary">
                <div className="spec-row">
                  <span className="spec-chip">{activeFlow.sourceName}</span>
                  <span className="spec-chip">{activeFlow.bpm} BPM</span>
                  <span className="spec-chip">
                    {formatDuration(activeFlow.durationSec)}
                  </span>
                  <span className="spec-chip">
                    {activeFlow.sections.length} sections
                  </span>
                  <span className="spec-chip">{activeFlow.cues.length} hit cues</span>
                  <span className="spec-chip">
                    {activeFlow.silences.length} silences
                  </span>
                </div>
                <p className="control-hint">
                  Claude receives both the spectrogram image below and a ready{' '}
                  <code>timeline.js</code> with all {activeFlow.beats.length} beat
                  timestamps so animations and cuts hit on-beat.
                </p>
              </div>
            ) : (
              <div className="alert-banner is-info">
                <Music size={15} />
                Upload a track here or select a Lemo-Opuscar project below to inspect its
                visual Music Flow Map.
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="studio-card">
        <div className="card-header">
          <div className="card-heading-group">
            <Upload size={18} className="accent-icon" />
            <div>
              <h2 className="card-title">Project Assets (PNG / Logo / Fonts)</h2>
              <p className="card-subtitle">
                Upload images, logos, SVG, fonts, or audio so Claude can import them
                into an ad project.
              </p>
            </div>
          </div>
        </div>

        <div className="controls-stack">
          <input
            ref={assetInputRef}
            type="file"
            multiple
            accept="image/*,.svg,.png,.jpg,.jpeg,.webp,.gif,.ttf,.otf,.woff,.woff2,.wav,.mp3,.m4a,.ogg"
            className="sr-only"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length > 0) void handleUploadAssets(files)
              e.currentTarget.value = ''
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-lg"
            disabled={isUploadingAssets || isBusy}
            onClick={() => assetInputRef.current?.click()}
          >
            <Upload size={17} />
            {isUploadingAssets
              ? 'Staging assets for Claude…'
              : 'Upload Image / Logo / Font / Audio Asset'}
          </button>

          {assetError ? (
            <div className="alert-banner is-error">{assetError}</div>
          ) : null}

          {stagedAssets.length > 0 ? (
            <>
              <div className="spec-row">
                {stagedAssets.map((asset) => (
                  <span key={asset.name} className="spec-chip">
                    {asset.name} ({(asset.size / 1024).toFixed(0)} KB)
                  </span>
                ))}
              </div>
              <div className="stills-strip">
                {stagedAssets
                  .filter((asset) => asset.mimeType.startsWith('image/'))
                  .map((asset) => (
                    <a
                      key={asset.name}
                      href={asset.url}
                      target="_blank"
                      rel="noreferrer"
                      className="still-thumb-link"
                      title={asset.name}
                    >
                      <img
                        src={asset.url}
                        alt={asset.name}
                        className="still-thumb-img"
                        loading="lazy"
                      />
                    </a>
                  ))}
              </div>
              <p className="control-hint">
                Staged for Claude. Ask Claude to call <code>framer_get_staged_media</code>{' '}
                to see them, then <code>lemo_import_staged_asset</code> to copy them into{' '}
                <code>films/&lt;project_id&gt;/assets/</code>.
              </p>
            </>
          ) : (
            <div className="alert-banner is-info">
              Upload a PNG/JPG/SVG logo or texture here. Claude Web can then import it
              into the ad project (the MCP tool itself only carries text/JSON).
            </div>
          )}
        </div>
      </section>

      <section className="studio-card">
        <div className="card-header">
          <div className="card-heading-group">
            <AudioLines size={18} className="accent-icon" />
            <div>
              <h2 className="card-title">Voiceover (ElevenLabs)</h2>
              <p className="card-subtitle">
                Check the connector's server key and save one directly if needed.
              </p>
            </div>
          </div>
          {voiceStatus?.defaultEngine === 'elevenlabs' ? (
            <span className="status-pill is-ready">
              <span className="status-dot is-success" />
              ElevenLabs Ready
            </span>
          ) : voiceStatus ? (
            <span className="status-pill">
              <span className="status-dot" />
              Edge Fallback
            </span>
          ) : null}
        </div>

        <div className="controls-stack">
          {voiceStatus ? (
            <div className="spec-row">
              <span className="spec-chip">
                Env key: {voiceStatus.hasEnvKey ? 'yes' : 'no'}
              </span>
              <span className="spec-chip">
                Stored key: {voiceStatus.hasStoredKey ? 'yes' : 'no'}
              </span>
              {voiceStatus.serviceName ? (
                <span className="spec-chip">Service: {voiceStatus.serviceName}</span>
              ) : null}
              {voiceStatus.commit ? (
                <span className="spec-chip">
                  Commit: {voiceStatus.commit.slice(0, 7)}
                </span>
              ) : null}
            </div>
          ) : null}

          {voiceStatus?.defaultEngine === 'edge' ? (
            <div className="alert-banner is-warning">
              No ElevenLabs key visible to this server. On Render, add{' '}
              <code>ELEVENLABS_API_KEY</code> under the service's Environment, save,
              and redeploy. Or save the key below (stored in the container until the
              next restart).
            </div>
          ) : null}

          <div className="inline-input-row">
            <input
              type="password"
              className="text-input-wide"
              placeholder="sk_..."
              value={elevenlabsKeyInput}
              onChange={(e) => setElevenlabsKeyInput(e.target.value)}
              autoComplete="off"
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isSavingKey || !elevenlabsKeyInput.trim()}
              onClick={() => void handleSaveElevenlabsKey()}
            >
              {isSavingKey ? 'Saving…' : 'Save Key'}
            </button>
          </div>

          {voiceKeyError ? (
            <div className="alert-banner is-error">{voiceKeyError}</div>
          ) : null}

          <p className="control-hint">
            The durable setup is an <code>ELEVENLABS_API_KEY</code> environment
            variable on Render. Saving here writes{' '}
            <code>.framer-workspace/elevenlabs_key.txt</code>, which is gitignored.
          </p>
        </div>
      </section>

      <section className="studio-card">
        <div className="card-header">
          <div className="card-heading-group">
            <Sparkles size={18} className="accent-icon" />
            <div>
              <h2 className="card-title">AI Image Generator (NVIDIA Flux)</h2>
              <p className="card-subtitle">
                Generate images via <code>flux-3-image-klein</code> into Framer staged
                assets (also available to Claude via <code>framer_generate_image</code>).
              </p>
            </div>
          </div>
          {imageGenStatus?.ready ? (
            <span className="status-pill is-ready">
              <span className="status-dot is-success" />
              Flux Ready
            </span>
          ) : (
            <span className="status-pill">
              <span className="status-dot" />
              Key Needed
            </span>
          )}
        </div>

        <div className="controls-stack">
          {!imageGenStatus?.ready ? (
            <div className="inline-input-row">
              <input
                type="password"
                className="text-input-wide"
                placeholder="nvapi-..."
                value={nvidiaKeyInput}
                onChange={(e) => setNvidiaKeyInput(e.target.value)}
                autoComplete="off"
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isSavingNvidiaKey || !nvidiaKeyInput.trim()}
                onClick={() => void handleSaveNvidiaKey()}
              >
                {isSavingNvidiaKey ? 'Saving…' : 'Save NVIDIA Key'}
              </button>
            </div>
          ) : null}

          <div className="inline-input-row">
            <input
              type="text"
              className="text-input-wide"
              placeholder="Describe an image to generate (1024x1024)…"
              value={imagePrompt}
              onChange={(e) => setImagePrompt(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={isGeneratingImage || !imagePrompt.trim()}
              onClick={() => void handleGenerateImage()}
            >
              <Wand2 size={14} />
              {isGeneratingImage ? 'Generating…' : 'Generate Image'}
            </button>
          </div>

          {imageGenError ? (
            <div className="alert-banner is-error">{imageGenError}</div>
          ) : null}

          {generatedImage ? (
            <div className="controls-stack">
              <div className="flow-image-frame">
                <img
                  src={generatedImage.apiUrl}
                  alt={generatedImage.filename}
                  className="flow-spectrogram-img"
                />
              </div>
              <div className="download-bar">
                <a
                  className="btn btn-secondary btn-sm"
                  href={`${generatedImage.apiUrl}?download=1`}
                  download
                >
                  <Download size={14} />
                  Download {generatedImage.filename}
                </a>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {activeFlow?.flowImageUrl ? (
        <section className="studio-card">
          <div className="card-header">
            <div className="card-heading-group">
              <AudioLines size={18} className="accent-icon" />
              <div>
                <h3 className="card-title">
                  Music Flow Map — {activeFlow.sourceName} ({activeFlow.bpm} BPM)
                </h3>
                <p className="card-subtitle">
                  This visual spectrogram + beat/cue timeline is sent directly into Claude
                  Web’s vision context.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void handleCopy('timeline', activeFlow.timelineJs)}
            >
              {copiedField === 'timeline' ? <Check size={14} /> : <Copy size={14} />}
              {copiedField === 'timeline' ? 'Copied timeline.js' : 'Copy timeline.js'}
            </button>
          </div>

          <div className="flow-image-frame">
            <img
              src={`${activeFlow.flowImageUrl}?v=${flowCacheStamp}`}
              alt={`Music flow spectrogram for ${activeFlow.sourceName}`}
              className="flow-spectrogram-img"
            />
          </div>

          <div className="flow-sections-grid">
            {activeFlow.sections.map((sec) => (
              <div key={sec.id} className="flow-section-card">
                <div className="flow-section-top">
                  <span className="meta-filename">{sec.id}</span>
                  <span className={`energy-badge is-${sec.energyLevel}`}>
                    {sec.energyLevel}
                  </span>
                </div>
                <div className="spec-row">
                  <span className="spec-chip">
                    {sec.t0.toFixed(1)}s – {sec.t1.toFixed(1)}s
                  </span>
                  <span className="spec-chip">{sec.avgRmsDb} dBFS</span>
                </div>
                <p className="flow-guidance-text">{sec.motionGuidance}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="studio-card">
        <div className="card-header">
          <div className="card-heading-group">
            <span className="step-badge">3</span>
            <div>
              <h2 className="card-title">
                Ad Projects &amp; Framer Downloads (lemo-opuscar/films)
              </h2>
              <p className="card-subtitle">
                Ads built by Claude Web appear here automatically with video, music,
                voiceover, and frame archives.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void refreshProjects(false)}
            disabled={isLoadingProjects || Boolean(studioAction)}
          >
            <RefreshCw size={14} className={isLoadingProjects ? 'spin-icon' : ''} />
            Refresh
          </button>
        </div>

        {studioAction ? (
          <div className="alert-banner is-info">
            <RefreshCw size={15} className="spin-icon" />
            {studioAction} — this may take a moment while headless Chrome / FFmpeg
            renders.
          </div>
        ) : null}
        {studioNotice ? (
          <div className="alert-banner is-info">{studioNotice}</div>
        ) : null}
        {studioError ? (
          <div className="alert-banner is-error" role="alert">
            {studioError}
          </div>
        ) : null}

        {projects.length === 0 && !isLoadingProjects ? (
          <div className="alert-banner is-info">
            No ad projects in <code>lemo-opuscar/films/</code> yet. Ask Claude Web via
            the MCP connector to create one!
          </div>
        ) : (
          <div className="studio-project-layout">
            <div className="project-list-col">
              {projects.map((proj) => (
                <button
                  key={proj.id}
                  type="button"
                  className={`project-item-btn ${selectedProject?.id === proj.id ? 'is-active' : ''}`}
                  onClick={() => setSelectedId(proj.id)}
                >
                  <div className="project-item-head">
                    <span className="meta-filename">{proj.id}</span>
                    {proj.bpm ? <span className="spec-chip">{proj.bpm} BPM</span> : null}
                  </div>
                  <div className="spec-row">
                    {proj.durationSec ? (
                      <span className="spec-chip">
                        {formatDuration(proj.durationSec)}
                      </span>
                    ) : null}
                    {proj.hasVideo ? <span className="spec-chip">MP4</span> : null}
                    {proj.hasAudioMix ? <span className="spec-chip">Audio</span> : null}
                    {proj.hasFramesZip ? <span className="spec-chip">Frames ZIP</span> : null}
                  </div>
                </button>
              ))}
            </div>

            {selectedProject ? (
              <div className="project-detail-col">
                <div className="result-header">
                  <div>
                    <h3 className="result-title">{selectedProject.title}</h3>
                    <div className="spec-row">
                      <span className="spec-chip">films/{selectedProject.id}</span>
                      {selectedProject.durationSec ? (
                        <span className="spec-chip">
                          {formatDuration(selectedProject.durationSec)}
                        </span>
                      ) : null}
                      {selectedProject.bpm ? (
                        <span className="spec-chip">{selectedProject.bpm} BPM</span>
                      ) : null}
                      {selectedProject.hasVoiceover ? (
                        <span className="spec-chip">Voiceover Ready</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="result-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={Boolean(studioAction) || isBusy}
                      onClick={() =>
                        void runProjectAction('Preview Stills', async () => {
                          const res = await previewStudioProject(selectedProject.id)
                          return res.project
                        })
                      }
                    >
                      <Layers size={14} />
                      Preview Stills
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={Boolean(studioAction) || isBusy}
                      onClick={() =>
                        void runProjectAction('Render Audio & Flow', async () => {
                          const res = await renderStudioAudio(selectedProject.id)
                          setStandaloneFlow(null)
                          return res.project
                        })
                      }
                    >
                      <Music size={14} />
                      Render Audio &amp; Flow
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={Boolean(studioAction) || isBusy}
                      onClick={() =>
                        void runProjectAction('Full Render (.mp4 + .zip)', async () => {
                          const res = await renderStudioVideo(selectedProject.id, {
                            fps: 24,
                            width: 1920,
                            height: 1080,
                            grain: 0,
                          })
                          setStandaloneFlow(null)
                          return res.project
                        })
                      }
                    >
                      <Play size={14} />
                      Render Full Ad
                    </button>
                  </div>
                </div>

                <div className="download-bar">
                  {selectedProject.videoUrl ? (
                    <a
                      className="btn btn-primary btn-sm"
                      href={`${selectedProject.videoUrl}?download=1`}
                      download
                    >
                      <Download size={14} />
                      Download MP4
                    </a>
                  ) : null}
                  {selectedProject.framesZipUrl ? (
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`${selectedProject.framesZipUrl}?download=1`}
                      download
                    >
                      <FileArchive size={14} />
                      Download Frames ZIP
                    </a>
                  ) : null}
                  {selectedProject.audioMixUrl ? (
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`${selectedProject.audioMixUrl}?download=1`}
                      download
                    >
                      <Music size={14} />
                      Download Audio WAV
                    </a>
                  ) : null}
                  {selectedProject.srtUrl ? (
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`${selectedProject.srtUrl}?download=1`}
                      download
                    >
                      <Subtitles size={14} />
                      Download Subtitles (.srt)
                    </a>
                  ) : null}
                  {selectedProject.framesZipUrl ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void handleSendToFramesEditor()}
                      disabled={Boolean(studioAction) || isBusy}
                    >
                      <Film size={14} />
                      Open in Frames → Video Editor
                    </button>
                  ) : null}
                </div>

                {selectedProject.videoUrl ? (
                  <div className="video-stage is-output">
                    <video
                      key={selectedProject.videoUrl}
                      src={selectedProject.videoUrl}
                      controls
                      playsInline
                      className="video-player"
                    />
                  </div>
                ) : selectedProject.contactSheetUrl ? (
                  <div className="flow-image-frame">
                    <img
                      src={selectedProject.contactSheetUrl}
                      alt={`Contact sheet for ${selectedProject.id}`}
                      className="flow-spectrogram-img"
                    />
                  </div>
                ) : (
                  <div className="alert-banner is-info">
                    Click <strong>Preview Stills</strong> for quick keyframes or{' '}
                    <strong>Render Full Ad</strong> to build the final video &amp;
                    frames ZIP.
                  </div>
                )}

                {selectedProject.audioMixUrl ? (
                  <div className="audio-player-bar">
                    <span className="inline-label">Mastered Mix / Score:</span>
                    <audio
                      key={selectedProject.audioMixUrl}
                      src={selectedProject.audioMixUrl}
                      controls
                      className="audio-player-el"
                    />
                  </div>
                ) : null}

                {selectedProject.stillUrls.length > 0 ? (
                  <div className="stills-strip">
                    {selectedProject.stillUrls.map((url) => (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="still-thumb-link"
                      >
                        <img src={url} alt="" className="still-thumb-img" loading="lazy" />
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>

      {hfProjects.length > 0 || hfJobs.length > 0 ? (
        <section className="studio-card">
          <div className="card-header">
            <div className="card-heading-group">
              <Film size={18} className="accent-icon" />
              <div>
                <h2 className="card-title">HyperFrames Compositions</h2>
                <p className="card-subtitle">
                  HTML-to-video compositions &amp; character rig renders created via{' '}
                  <code>hf_*</code> MCP tools.
                </p>
              </div>
            </div>
          </div>

          <div className="controls-stack">
            {hfJobs
              .filter((j) => j.status === 'queued' || j.status === 'rendering')
              .map((job) => (
                <div key={job.jobId} className="alert-banner is-info">
                  <RefreshCw size={14} className="spin-icon" />
                  Rendering <strong>{job.projectId}</strong> ({job.progress}% — {job.stage})
                </div>
              ))}

            {hfProjects.map((proj) => (
              <div key={proj.id} className="flow-section-card">
                <div className="flow-section-top">
                  <span className="meta-filename">{proj.title}</span>
                  <div className="spec-row">
                    {proj.hasRig ? <span className="spec-chip">Character Rig</span> : null}
                    {proj.durationSec ? (
                      <span className="spec-chip">{proj.durationSec}s</span>
                    ) : null}
                    {proj.width && proj.height ? (
                      <span className="spec-chip">
                        {proj.width}×{proj.height}
                      </span>
                    ) : null}
                  </div>
                </div>
                {proj.latestMp4Url ? (
                  <div className="controls-stack">
                    <div className="video-stage is-output">
                      <video
                        key={proj.latestMp4Url}
                        src={proj.latestMp4Url}
                        controls
                        playsInline
                        className="video-player"
                      />
                    </div>
                    <div className="download-bar">
                      <a
                        className="btn btn-primary btn-sm"
                        href={`${proj.latestMp4Url}?download=1`}
                        download
                      >
                        <Download size={14} />
                        Download MP4
                      </a>
                    </div>
                  </div>
                ) : (
                  <p className="control-hint">
                    No MP4 rendered yet — ask Claude to run <code>hf_render_video</code>.
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
