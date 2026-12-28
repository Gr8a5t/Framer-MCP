import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HyperframesService, type HyperframesQuality } from './hyperframesService.ts'
import { VALID_RIG_MOVES } from './hyperframesRig.ts'
import { ImageGenService, type ImageGenTarget } from './imageGenService.ts'
import {
  StudioService,
  mimeTypeForName,
  type ProjectFileInput,
  type VoiceoverLineInput,
} from './studioService.ts'

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const SERVER_INFO = {
  name: 'framer-lemo-opuscar-mcp',
  version: '1.0.0',
}

const SERVER_INSTRUCTIONS = [
  'You are connected to Framer + Lemo-Opuscar Motion Ad Studio.',
  'Use these tools to create motion-design video ads (with synced music, sound effects, voiceovers, and captions) and deliver them directly into the Framer web app for the user to preview and download.',
  'Workflow for music-synced ads:',
  '1) If the user uploaded video/frames or music in Framer, call framer_get_staged_media or lemo_analyze_music_flow to SEE the Music Flow Spectrogram PNG + BPM, beats, downbeats, cues, silences, and timelineJs.',
  '2) Pick a visual style with lemo_list_styles and read its STYLE.md + DIRECTOR.md / TECHNIQUE.md / INSTRUMENTS.md / sfx.py with lemo_read_guide.',
  '3) Create an ad project in lemo-opuscar/films/<project_id>/ using lemo_save_ad_project. Every page must expose window.DUR, window.READY = true, window.render(t) (deterministic), optional window.EV = [{t, type, ...}], and window.TEXTS(t). Use absolute library URLs like /core/lib.js. For user-uploaded PNG/JPG/SVG/logo/font assets, call framer_get_staged_media to see the staged assets, then lemo_import_staged_asset to copy them into films/<project_id>/assets/ (or pass base64/data-URL values directly in lemo_save_ad_project). Reference imported assets as /films/<project_id>/<path>.',
  '4) Generate voiceovers with lemo_generate_voiceover (supports realistic ElevenLabs voices via engine="elevenlabs" or ingesting audio_url/audio_base64 from Claude Web’s ElevenLabs Connector, plus Edge TTS or Kokoro; returns dur.json and Whisper word timestamps words.json), write music/score.py + mix.py, and verify the mix with lemo_render_audio_mix (returns mix spectrogram PNG + flow JSON).',
  '5) Render and visually inspect keyframes + contact sheet with lemo_preview_ad_frames.',
  '6) Render the finished -14 LUFS video (.mp4) and frames archive (.zip) directly into Framer with lemo_render_ad_to_framer.',
  'HyperFrames HTML-to-Video & Character Rig workflow:',
  '- Use hf_create_or_edit_composition to create/edit a HyperFrames HTML composition (with optional seekable jointed character rig supporting moves: idle, talk, blink, wave, point, shrug, jump).',
  '- Use hf_upload_asset to upload character part PNG/SVGs or audio into the composition assets/ folder.',
  '- Use hf_preview_frames to inspect still PNGs at specific timestamps.',
  '- Use hf_render_video to start a background MP4 render and hf_render_status to poll progress and get the MP4 download URL.',
].join('\n')

export const MCP_TOOLS: ToolDefinition[] = [
  {
    name: 'lemo_list_styles',
    description:
      'List all 99 Lemo-Opuscar motion design styles, available guide files, and existing ad projects in films/. Optional keyword query filters styles.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword filter (e.g. "crt", "swiss", "kinetic", "3d", "blueprint").',
        },
      },
    },
  },
  {
    name: 'lemo_read_guide',
    description:
      'Read a Lemo-Opuscar style guide (STYLE.md by slug, e.g. "ascii-crt" or "dark-tech-keynote") or production guide ("DIRECTOR.md", "TECHNIQUE.md", "core/README.md", "core/lib.js", "INSTRUMENTS.md", "sfx.py", "pluck.py"), or a project file under films/<id>/....',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description:
            'Style slug (e.g. "ascii-crt"), guide name ("DIRECTOR.md", "TECHNIQUE.md", "INSTRUMENTS.md", "sfx.py"), or relative path ("films/wirebreak/timeline.js").',
        },
      },
      required: ['target'],
    },
  },
  {
    name: 'framer_get_staged_media',
    description:
      'Inspect media currently staged by the user in the Framer UI (extracted video frames as images + audio/music flow JSON and spectrogram PNG). Use this whenever the user clicked "Send to Claude MCP" in Framer.',
    inputSchema: {
      type: 'object',
      properties: {
        max_frames: {
          type: 'number',
          description: 'Maximum evenly-spaced sample frames to return as images (1-16, default 8).',
        },
      },
    },
  },
  {
    name: 'lemo_analyze_music_flow',
    description:
      'Convert an audio or video file (or an existing project track) into a visual Music Flow Spectrogram PNG + structured Beat/Cue/Energy/Silence JSON and ready-to-use timeline.js so you can see the music flow and sync motion design ads to every beat and drop.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Analyze audio from films/<project_id>/ (mix.wav or music/score.wav).',
        },
        file_path: {
          type: 'string',
          description: 'Optional absolute path or path relative to lemo-opuscar/ of an audio/video file.',
        },
      },
    },
  },
  {
    name: 'lemo_save_ad_project',
    description:
      'Create or update files in a motion design ad project under lemo-opuscar/films/<project_id>/ (e.g. index.html, main.js, timeline.js, lines.json, music/score.py, mix.py, TREATMENT.md, CREDITS). Values may be UTF-8 text, a data: URL, or { base64, mimeType } for binary assets (PNG/JPG/WebP/SVG/fonts/audio).',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Short lowercase project slug (e.g. "nova-launch-ad").',
        },
        files: {
          type: 'object',
          description:
            'Map of relative file paths within the project folder to UTF-8 text, data URLs, or { base64, mimeType } binary payloads.',
          additionalProperties: true,
        },
      },
      required: ['project_id', 'files'],
    },
  },
  {
    name: 'lemo_import_staged_asset',
    description:
      'Copy an asset uploaded in the Framer UI (or a staged video frame) into an ad project under lemo-opuscar/films/<project_id>/. Use this to bring user-uploaded PNG/JPG/WebP/SVG logos, textures, fonts, or audio into the film, then reference them in HTML as /films/<project_id>/<target_path> (or relative path).',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Project slug to copy the asset into.',
        },
        name: {
          type: 'string',
          description:
            'Staged asset filename or staged frame filename from framer_get_staged_media (e.g. "logo.png" or "frame_00001.jpg").',
        },
        target_path: {
          type: 'string',
          description:
            'Optional destination inside the project (default "assets/<name>").',
        },
      },
      required: ['project_id', 'name'],
    },
  },
  {
    name: 'lemo_read_project_file',
    description:
      'Read a file inside an existing ad project under lemo-opuscar/films/<project_id>/. Text files return text; PNG/JPG/WebP/GIF images return an image block so you can inspect them visually.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        path: { type: 'string', description: 'Relative path inside the project, e.g. "main.js" or "assets/logo.png".' },
      },
      required: ['project_id', 'path'],
    },
  },
  {
    name: 'lemo_generate_voiceover',
    description:
      'Prepare/synthesize voiceover WAV files (24 kHz mono) for lines.json and optionally run faster-whisper ASR check for word-level timestamps (voices/words.json & voices/dur.json). Supports realistic ElevenLabs voices EITHER by passing audio_url / audio_base64 generated by Claude Web’s ElevenLabs Connector onto each line, OR by setting engine="elevenlabs" with default_voice (e.g. "Adam", "Rachel", "Josh", "Brian", or a voice_id) + elevenlabs_api_key (saved locally for reuse). Falls back to Edge Neural TTS ("edge") or offline Kokoro ("kokoro").',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        lines: {
          type: 'array',
          description: 'Optional lines array to write to lines.json before synthesis/ingestion.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              t: { type: 'number' },
              voice: {
                type: 'string',
                description: 'ElevenLabs voice name/ID (e.g. "Adam", "Rachel", "Brian", "George") or Edge voice (e.g. "en-US-GuyNeural").',
              },
              rate: { type: 'string', description: 'e.g. "+0%", "+8%", "-5%" (Edge TTS).' },
              pitch: { type: 'string', description: 'e.g. "+0Hz" (Edge TTS).' },
              text: { type: 'string' },
              say: { type: 'string' },
              asr: { type: 'string' },
              audio_url: {
                type: 'string',
                description: 'HTTP/HTTPS URL to an external audio clip (e.g. returned by an ElevenLabs MCP connector) to ingest for this line.',
              },
              audio_base64: {
                type: 'string',
                description: 'Base64-encoded audio (or data:audio/...;base64,...) generated externally (e.g. from ElevenLabs) to ingest for this line.',
              },
              stability: {
                type: 'number',
                description: 'ElevenLabs voice stability (0-1, default 0.5).',
              },
              similarity_boost: {
                type: 'number',
                description: 'ElevenLabs voice similarity_boost (0-1, default 0.75).',
              },
            },
            required: ['id', 'text'],
          },
        },
        engine: {
          type: 'string',
          enum: ['elevenlabs', 'edge', 'kokoro'],
          description: 'Voice engine: "elevenlabs" (realistic neural voice via API or audio_url/audio_base64 ingestion), "edge" (Microsoft Edge Neural TTS), or "kokoro" (offline).',
        },
        default_voice: { type: 'string' },
        elevenlabs_api_key: {
          type: 'string',
          description: 'Optional ElevenLabs API key; persisted locally in .framer-workspace/elevenlabs_key.txt for reuse.',
        },
        model_id: {
          type: 'string',
          description: 'Optional ElevenLabs model ID (default "eleven_multilingual_v2").',
        },
        run_asr_check: { type: 'boolean' },
        lang: { type: 'string', description: 'ASR language code ("en", "zh", "auto").' },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'lemo_render_audio_mix',
    description:
      'Export window.EV -> events.json, run music/score.py and mix.py to build mix.wav (music + procedural SFX + voiceover), and return the resulting Music Flow JSON + visual spectrogram PNG so you can verify audio pacing. Skips up-to-date cached steps unless force=true.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        force: {
          type: 'boolean',
          description: 'Set true to re-synthesize score.wav, events.json, and mix.wav even if files appear up to date.',
        },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'lemo_preview_ad_frames',
    description:
      'Render preview stills + a contact sheet JPEG for visual inspection and run readcheck.mjs on on-screen text timings. Returns the contact sheet and keyframe images directly so you can inspect visual quality before full rendering.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        times: {
          type: 'array',
          items: { type: 'number' },
          description: 'Specific timestamps in seconds to render (e.g. [0.5, 3.0, 8.0, 14.5]).',
        },
        range: {
          type: 'string',
          description: 'Range a:b:step in seconds (e.g. "0:15:2.5").',
        },
        width: { type: 'number', description: 'Preview width (even, default 1280).' },
        height: { type: 'number', description: 'Preview height (even, default 720).' },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'lemo_render_ad_to_framer',
    description:
      'Render the full motion design ad (24/30/60 fps frames via headless Chrome + -14 LUFS loudnorm audio mastering + frames .zip bundle) and publish it directly into the Framer web app for immediate preview and download.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        fps: { type: 'number', description: 'Target frame rate (default 24; 24, 30, or 60).' },
        width: { type: 'number', description: 'Output width (even, default 1920).' },
        height: { type: 'number', description: 'Output height (even, default 1080; use 1080x1920 for vertical reels).' },
        grain: { type: 'number', description: 'Film grain strength (0 for clean vector/UI, 2 for film look).' },
        workers: { type: 'number', description: 'Parallel Chrome render workers (1-4, default 1; automatically capped on low-RAM servers).' },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'hf_create_or_edit_composition',
    description:
      'Create or edit a HyperFrames HTML-to-video composition (index.html, CSS/JS files) with optional reusable seekable jointed character rig. Supports moves: idle, talk, blink, wave, point, shrug, jump.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Short lowercase HyperFrames project slug (e.g. "mascot-demo").',
        },
        title: { type: 'string', description: 'Optional composition title.' },
        width: { type: 'number', description: 'Even width in pixels (16-4096, default 1280).' },
        height: { type: 'number', description: 'Even height in pixels (16-4096, default 720).' },
        duration: { type: 'number', description: 'Duration in seconds (0.5-600, default 5).' },
        background: { type: 'string', description: 'CSS background value for the stage.' },
        audio_file: { type: 'string', description: 'Relative path to audio inside project (e.g. "assets/voice.mp3").' },
        html: { type: 'string', description: 'Optional full custom index.html to write directly.' },
        files: {
          type: 'object',
          description: 'Optional map of relative text file paths (.html, .css, .js, .json, .svg) to UTF-8 content.',
          additionalProperties: true,
        },
        include_character_rig: {
          type: 'boolean',
          description: 'Set true to include the reusable deterministic jointed character rig (rig.js + rig.css).',
        },
        rig_cues: {
          type: 'array',
          description: `Timeline cues for the character rig. Each move must be one of: ${VALID_RIG_MOVES.join(', ')}.`,
          items: {
            type: 'object',
            properties: {
              move: { type: 'string', enum: [...VALID_RIG_MOVES] },
              start: { type: 'number', description: 'Start time in seconds.' },
              duration: { type: 'number', description: 'Cue duration in seconds.' },
              intensity: { type: 'number', description: 'Optional intensity multiplier (0-2, default 1).' },
            },
            required: ['move', 'start', 'duration'],
          },
        },
        rig_parts: {
          type: 'object',
          description: 'Optional custom part image paths (relative to project) for head, torso, armL, forearmL, armR, forearmR, legL, legR.',
          additionalProperties: true,
        },
        rig_scale: { type: 'number', description: 'Character scale multiplier (default 1).' },
        rig_x: { type: 'number', description: 'Character X offset in pixels (default 0).' },
        rig_y: { type: 'number', description: 'Character Y offset in pixels (default 0).' },
        accent_color: { type: 'string', description: 'Rig badge/accent hex color.' },
        skin_color: { type: 'string', description: 'Rig skin hex color.' },
        suit_color: { type: 'string', description: 'Rig suit hex color.' },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'hf_upload_asset',
    description:
      'Upload a character part (PNG/JPG/WebP/SVG), font, or audio file into a HyperFrames composition assets/ folder, or copy one from Framer staged assets.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'HyperFrames project slug.' },
        name: { type: 'string', description: 'Filename (e.g. "head.png" or "track.mp3").' },
        base64: { type: 'string', description: 'Base64 or data: URL payload.' },
        from_staged_name: {
          type: 'string',
          description: 'Optional staged asset/frame filename from framer_get_staged_media.',
        },
        target_path: {
          type: 'string',
          description: 'Optional relative path inside the project (default "assets/<name>").',
        },
      },
      required: ['project_id', 'name'],
    },
  },
  {
    name: 'hf_preview_frames',
    description:
      'Render deterministic still PNG frames from a HyperFrames composition at specified timestamps and return them as images for visual inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'HyperFrames project slug.' },
        timestamps: {
          type: 'array',
          items: { type: 'number' },
          description: 'Exact timestamps in seconds to capture (e.g. [0, 1.2, 2.5, 4.5]).',
        },
        count: {
          type: 'number',
          description: 'If timestamps is omitted, number of evenly-spaced frames to capture (1-10, default 4).',
        },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'hf_render_video',
    description:
      'Start a background HyperFrames MP4 render job and return job_id immediately so requests never time out. Poll progress with hf_render_status.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'HyperFrames project slug.' },
        fps: { type: 'number', description: 'Frame rate (1-60, default 24).' },
        width: { type: 'number', description: 'Even width in pixels (default 1280).' },
        height: { type: 'number', description: 'Even height in pixels (default 720).' },
        quality: {
          type: 'string',
          enum: ['draft', 'standard', 'high'],
          description: 'Render quality preset (default "standard").',
        },
        output_name: { type: 'string', description: 'Optional output MP4 filename.' },
      },
      required: ['project_id'],
    },
  },
  {
    name: 'hf_render_status',
    description:
      'Check the progress, logs, and MP4 download URL of a HyperFrames background render job.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: 'Render job ID returned by hf_render_video.' },
      },
      required: ['job_id'],
    },
  },
  {
    name: 'framer_generate_image',
    description:
      'Generate an image using NVIDIA Flux (flux-3-image-klein) and save it directly into Framer staged assets, a HyperFrames project, or a Lemo-Opuscar project. Returns the generated image so you can inspect it visually.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed image generation prompt.' },
        width: { type: 'number', description: 'Even width 256-2048 (default 1024).' },
        height: { type: 'number', description: 'Even height 256-2048 (default 1024).' },
        steps: { type: 'number', description: 'Diffusion steps 1-50 (default 28).' },
        image: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional reference images (data:image/...;base64,... URLs or staged asset filenames).',
        },
        filename: { type: 'string', description: 'Optional output filename (e.g. "hero-bg.jpg").' },
        target: {
          type: 'string',
          enum: ['staged', 'hyperframes', 'lemo'],
          description: 'Where to save the image: "staged" (default), "hyperframes", or "lemo".',
        },
        project_id: {
          type: 'string',
          description: 'Required when target is "hyperframes" or "lemo".',
        },
      },
      required: ['prompt'],
    },
  },
]

export class McpServerHandler {
  private readonly studio: StudioService
  private readonly hyperframes: HyperframesService
  private readonly imageGen: ImageGenService
  private readonly sseSessions = new Map<string, http.ServerResponse>()

  constructor(
    studio: StudioService,
    hyperframes?: HyperframesService,
    imageGen?: ImageGenService,
  ) {
    this.studio = studio
    this.hyperframes = hyperframes ?? new HyperframesService(studio.rootDir)
    this.imageGen = imageGen ?? new ImageGenService(studio.rootDir)
  }

  async handleJsonRpc(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const isNotification = req.id === undefined
    const id = req.id ?? null

    try {
      switch (req.method) {
        case 'initialize': {
          const clientVer =
            typeof req.params?.protocolVersion === 'string'
              ? req.params.protocolVersion
              : '2025-03-26'
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: clientVer,
              capabilities: {
                tools: { listChanged: false },
                prompts: { listChanged: false },
                resources: { listChanged: false },
              },
              serverInfo: SERVER_INFO,
              instructions: SERVER_INSTRUCTIONS,
            },
          }
        }

        case 'notifications/initialized':
        case 'notifications/cancelled':
          if (isNotification) return null
          return { jsonrpc: '2.0', id, result: {} }

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} }

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: MCP_TOOLS },
          }

        case 'tools/call': {
          const name = typeof req.params?.name === 'string' ? req.params.name : ''
          const args =
            req.params?.arguments && typeof req.params.arguments === 'object'
              ? (req.params.arguments as Record<string, unknown>)
              : {}
          const toolResult = await this.executeTool(name, args)
          return { jsonrpc: '2.0', id, result: toolResult }
        }

        case 'prompts/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              prompts: [
                {
                  name: 'create-music-synced-video-ad',
                  description:
                    'Design and render a complete motion-design video ad synced to music flow, voiceover, and sound effects, then push it to Framer.',
                  arguments: [
                    { name: 'topic', description: 'Product, brand, or ad message', required: true },
                    { name: 'style', description: 'Preferred visual style (optional)', required: false },
                  ],
                },
              ],
            },
          }

        case 'prompts/get': {
          const args =
            req.params?.arguments && typeof req.params.arguments === 'object'
              ? (req.params.arguments as Record<string, string>)
              : {}
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Motion design ad production prompt',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Create a motion-design video ad about: ${args.topic || 'the staged media'}${args.style ? ` in style "${args.style}"` : ''}. First check framer_get_staged_media or lemo_list_styles, analyze any music flow with lemo_analyze_music_flow so you can see the beat map spectrogram, write TREATMENT.md + timeline.js + index.html/main.js + lines.json + score.py + mix.py with lemo_save_ad_project, synthesize voiceover, render audio mix, inspect frames with lemo_preview_ad_frames, and publish the final ad to Framer with lemo_render_ad_to_framer.`,
                  },
                },
              ],
            },
          }
        }

        case 'resources/list':
          return { jsonrpc: '2.0', id, result: { resources: [] } }

        case 'resources/templates/list':
          return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } }

        default:
          if (isNotification) return null
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `Method not found: ${req.method}`,
            },
          }
      }
    } catch (error) {
      if (isNotification) return null
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }

  async executeTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ content: McpContentBlock[]; isError?: boolean }> {
    try {
      switch (name) {
        case 'lemo_list_styles': {
          const query = typeof args.query === 'string' ? args.query : undefined
          const data = this.studio.listStyles(query)
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(data, null, 2),
              },
            ],
          }
        }

        case 'lemo_read_guide': {
          const target = String(args.target ?? '')
          const guide = this.studio.readGuide(target)
          return {
            content: [
              {
                type: 'text',
                text: `# ${guide.path}${guide.truncated ? ' (truncated)' : ''}\n\n${guide.content}`,
              },
            ],
          }
        }

        case 'framer_get_staged_media': {
          const maxFrames = typeof args.max_frames === 'number' ? args.max_frames : 8
          const staged = this.studio.getStagedMedia(maxFrames)
          if (!staged.manifest && staged.assets.length === 0 && staged.sampleFrames.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: 'No media is currently staged from the Framer UI. Ask the user to drop a video or audio track in Framer and click "Send to Claude MCP", upload image/logo assets in the Ad Studio "Project Assets" card, or use lemo_list_styles + lemo_save_ad_project to create an original ad from scratch.',
                },
              ],
            }
          }

          const content: McpContentBlock[] = [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  manifest: staged.manifest,
                  flowSummary: staged.flowSummary,
                  assets: staged.assets.map(({ base64: _base64, ...meta }) => meta),
                },
                null,
                2,
              ),
            },
          ]

          if (staged.flowPngBase64) {
            content.push({
              type: 'image',
              data: staged.flowPngBase64,
              mimeType: 'image/png',
            })
          }

          for (const frame of staged.sampleFrames) {
            content.push({
              type: 'image',
              data: frame.base64,
              mimeType: frame.mimeType,
            })
          }

          for (const asset of staged.assets) {
            if (asset.base64 && asset.mimeType.startsWith('image/')) {
              content.push({
                type: 'image',
                data: asset.base64,
                mimeType: asset.mimeType,
              })
            }
          }
          return { content }
        }

        case 'lemo_analyze_music_flow': {
          const projectId =
            typeof args.project_id === 'string' ? args.project_id : undefined
          const filePath =
            typeof args.file_path === 'string' ? args.file_path : undefined

          if (projectId) {
            const proj = this.studio.getProjectSummary(projectId)
            const outDir = path.join(this.studio.filmsDir, proj.id, 'out')
            const audioRel =
              proj.files.includes('mix.wav')
                ? 'mix.wav'
                : this.studio.resolveProjectFilePath(proj.id, 'music/score.wav')
            const absAudio = path.isAbsolute(audioRel)
              ? audioRel
              : this.studio.resolveProjectFilePath(proj.id, audioRel)
            const analyzed = await this.studio.analyzeAudioFile(
              absAudio,
              outDir,
              'music_flow',
            )
            const pngB64 = fs.readFileSync(analyzed.pngPath).toString('base64')
            return {
              content: [
                { type: 'text', text: JSON.stringify(analyzed.summary, null, 2) },
                { type: 'image', data: pngB64, mimeType: 'image/png' },
              ],
            }
          }

          if (!filePath) {
            throw new Error('Provide either project_id or file_path.')
          }
          const resolved = path.isAbsolute(filePath)
            ? filePath
            : path.resolve(this.studio.lemoRoot, filePath)
          const analyzed = await this.studio.analyzeAudioFile(resolved)
          const pngB64 = fs.readFileSync(analyzed.pngPath).toString('base64')
          return {
            content: [
              { type: 'text', text: JSON.stringify(analyzed.summary, null, 2) },
              { type: 'image', data: pngB64, mimeType: 'image/png' },
            ],
          }
        }

        case 'lemo_save_ad_project': {
          const projectId = String(args.project_id ?? '')
          let filesRaw = args.files
          if (typeof filesRaw === 'string') {
            try {
              filesRaw = JSON.parse(filesRaw) as unknown
            } catch {
              throw new Error('files must be a JSON object mapping relative paths to file contents.')
            }
          }
          if (!filesRaw || typeof filesRaw !== 'object' || Array.isArray(filesRaw)) {
            throw new Error('files must be a map of relative path -> content.')
          }
          const files: Record<string, ProjectFileInput> = {}
          for (const [k, v] of Object.entries(filesRaw as Record<string, unknown>)) {
            if (typeof v === 'string') {
              files[k] = v
            } else if (v && typeof v === 'object') {
              const obj = v as Record<string, unknown>
              if (typeof obj.base64 === 'string' || typeof obj.dataUrl === 'string') {
                files[k] = obj as ProjectFileInput
              } else {
                files[k] = JSON.stringify(v, null, 2)
              }
            } else {
              files[k] = JSON.stringify(v, null, 2)
            }
          }
          const res = this.studio.saveProjectFiles(projectId, files)
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          }
        }

        case 'lemo_import_staged_asset': {
          const projectId = String(args.project_id ?? '')
          const name = String(args.name ?? '')
          const targetPath =
            typeof args.target_path === 'string' ? args.target_path : undefined
          const res = this.studio.importStagedAsset(projectId, name, targetPath)
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          }
        }

        case 'lemo_read_project_file': {
          const projectId = String(args.project_id ?? '')
          const relPath = String(args.path ?? '')
          const absPath = this.studio.resolveProjectFilePath(projectId, relPath)
          if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
            throw new Error(`File "${relPath}" not found in project "${projectId}".`)
          }
          const mimeType = mimeTypeForName(relPath)
          const isRasterImage =
            mimeType === 'image/png' ||
            mimeType === 'image/jpeg' ||
            mimeType === 'image/webp' ||
            mimeType === 'image/gif'
          if (isRasterImage) {
            const bytes = fs.statSync(absPath).size
            if (bytes > 20 * 1024 * 1024) {
              throw new Error(`Image "${relPath}" is too large to return (${bytes} bytes).`)
            }
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ path: relPath, mimeType, bytes }, null, 2),
                },
                {
                  type: 'image',
                  data: fs.readFileSync(absPath).toString('base64'),
                  mimeType,
                },
              ],
            }
          }
          const text = this.studio.readProjectFile(projectId, relPath)
          return {
            content: [{ type: 'text', text }],
          }
        }

        case 'lemo_generate_voiceover': {
          const projectId = String(args.project_id ?? '')
          let rawLines = args.lines
          if (typeof rawLines === 'string') {
            try {
              rawLines = JSON.parse(rawLines) as unknown
            } catch {
              rawLines = undefined
            }
          }
          const lines = Array.isArray(rawLines)
            ? (rawLines as VoiceoverLineInput[])
            : undefined
          const engine =
            args.engine === 'elevenlabs' ||
            args.engine === 'kokoro' ||
            args.engine === 'edge'
              ? args.engine
              : undefined
          const defaultVoice =
            typeof args.default_voice === 'string' ? args.default_voice : undefined
          const elevenlabsApiKey =
            typeof args.elevenlabs_api_key === 'string'
              ? args.elevenlabs_api_key
              : undefined
          const modelId =
            typeof args.model_id === 'string' ? args.model_id : undefined
          const runAsrCheck =
            typeof args.run_asr_check === 'boolean' ? args.run_asr_check : true
          const lang = typeof args.lang === 'string' ? args.lang : 'auto'

          const res = await this.studio.generateVoiceover(projectId, {
            lines,
            engine,
            defaultVoice,
            elevenlabsApiKey,
            modelId,
            runAsrCheck,
            lang,
          })
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          }
        }

        case 'lemo_render_audio_mix': {
          const projectId = String(args.project_id ?? '')
          const force = args.force === true
          const res = await this.studio.renderAudioMix(projectId, { force })
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    projectId: res.projectId,
                    audioPath: res.audioPath,
                    flowSummary: res.flowSummary,
                    logs: res.logs,
                  },
                  null,
                  2,
                ),
              },
              {
                type: 'image',
                data: res.flowPngBase64,
                mimeType: 'image/png',
              },
            ],
          }
        }

        case 'lemo_preview_ad_frames': {
          const projectId = String(args.project_id ?? '')
          let rawTimes = args.times
          if (typeof rawTimes === 'string') {
            try {
              rawTimes = JSON.parse(rawTimes) as unknown
            } catch {
              rawTimes = undefined
            }
          }
          const times = Array.isArray(rawTimes)
            ? rawTimes.filter((n): n is number => typeof n === 'number')
            : undefined
          const range = typeof args.range === 'string' ? args.range : undefined
          const width = typeof args.width === 'number' ? args.width : 1280
          const height = typeof args.height === 'number' ? args.height : 720

          const preview = await this.studio.previewProjectFrames(projectId, {
            times,
            range,
            width,
            height,
          })

          const content: McpContentBlock[] = [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  projectId: preview.projectId,
                  durSec: preview.durSec,
                  eventsCount: preview.eventsCount,
                  stillPaths: preview.stillPaths,
                  readcheckReport: preview.readcheckReport,
                },
                null,
                2,
              ),
            },
          ]

          if (preview.contactSheetBase64) {
            content.push({
              type: 'image',
              data: preview.contactSheetBase64,
              mimeType: 'image/jpeg',
            })
          }
          for (const st of preview.stillImages) {
            content.push({
              type: 'image',
              data: st.base64,
              mimeType: 'image/jpeg',
            })
          }
          return { content }
        }

        case 'lemo_render_ad_to_framer': {
          const projectId = String(args.project_id ?? '')
          const fps = typeof args.fps === 'number' ? args.fps : 24
          const width = typeof args.width === 'number' ? args.width : 1920
          const height = typeof args.height === 'number' ? args.height : 1080
          const grain = typeof args.grain === 'number' ? args.grain : 0
          const workers = typeof args.workers === 'number' ? args.workers : 1

          const res = await this.studio.renderAdToFramer(projectId, {
            fps,
            width,
            height,
            grain,
            workers,
          })

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    status: 'published_to_framer',
                    message:
                      `Rendered and published "${res.project.id}" to Framer! Tell the user they can now preview and download the video (.mp4), audio mix (.wav), frames (.zip), and subtitles (.srt) inside Framer's "Claude MCP & Ad Studio" tab.`,
                    project: res.project,
                    logs: res.logs,
                  },
                  null,
                  2,
                ),
              },
            ],
          }
        }

        case 'hf_create_or_edit_composition': {
          const projectId = String(args.project_id ?? '')
          let filesRaw = args.files
          if (typeof filesRaw === 'string') {
            try {
              filesRaw = JSON.parse(filesRaw) as unknown
            } catch {
              throw new Error('files must be a JSON object.')
            }
          }
          const files =
            filesRaw && typeof filesRaw === 'object' && !Array.isArray(filesRaw)
              ? Object.fromEntries(
                  Object.entries(filesRaw as Record<string, unknown>).map(([k, v]) => [
                    k,
                    typeof v === 'string' ? v : JSON.stringify(v, null, 2),
                  ]),
                )
              : undefined

          let rigCues = args.rig_cues
          if (typeof rigCues === 'string') {
            try {
              rigCues = JSON.parse(rigCues) as unknown
            } catch {
              rigCues = undefined
            }
          }

          let rigParts = args.rig_parts
          if (typeof rigParts === 'string') {
            try {
              rigParts = JSON.parse(rigParts) as unknown
            } catch {
              rigParts = undefined
            }
          }

          const res = this.hyperframes.createOrEditComposition({
            projectId,
            title: typeof args.title === 'string' ? args.title : undefined,
            width: typeof args.width === 'number' ? args.width : undefined,
            height: typeof args.height === 'number' ? args.height : undefined,
            duration: typeof args.duration === 'number' ? args.duration : undefined,
            background: typeof args.background === 'string' ? args.background : undefined,
            audioFile: typeof args.audio_file === 'string' ? args.audio_file : undefined,
            html: typeof args.html === 'string' ? args.html : undefined,
            files,
            includeCharacterRig: args.include_character_rig === true,
            rigCues,
            rigParts:
              rigParts && typeof rigParts === 'object' && !Array.isArray(rigParts)
                ? (rigParts as Record<string, string>)
                : undefined,
            rigScale: typeof args.rig_scale === 'number' ? args.rig_scale : undefined,
            rigX: typeof args.rig_x === 'number' ? args.rig_x : undefined,
            rigY: typeof args.rig_y === 'number' ? args.rig_y : undefined,
            accentColor: typeof args.accent_color === 'string' ? args.accent_color : undefined,
            skinColor: typeof args.skin_color === 'string' ? args.skin_color : undefined,
            suitColor: typeof args.suit_color === 'string' ? args.suit_color : undefined,
          })
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          }
        }

        case 'hf_upload_asset': {
          const res = this.hyperframes.uploadAsset({
            projectId: String(args.project_id ?? ''),
            name: String(args.name ?? ''),
            base64: typeof args.base64 === 'string' ? args.base64 : undefined,
            fromStagedName:
              typeof args.from_staged_name === 'string'
                ? args.from_staged_name
                : undefined,
            targetPath:
              typeof args.target_path === 'string' ? args.target_path : undefined,
          })
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          }
        }

        case 'hf_preview_frames': {
          let rawTs = args.timestamps
          if (typeof rawTs === 'string') {
            try {
              rawTs = JSON.parse(rawTs) as unknown
            } catch {
              rawTs = undefined
            }
          }
          const timestamps = Array.isArray(rawTs)
            ? rawTs.filter((n): n is number => typeof n === 'number')
            : undefined
          const count = typeof args.count === 'number' ? args.count : undefined
          const res = await this.hyperframes.previewFrames(String(args.project_id ?? ''), {
            timestamps,
            count,
          })
          const content: McpContentBlock[] = [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  projectId: res.projectId,
                  frameNames: res.frames.map((f) => f.name),
                },
                null,
                2,
              ),
            },
          ]
          for (const frame of res.frames) {
            content.push({
              type: 'image',
              data: frame.base64,
              mimeType: frame.mimeType,
            })
          }
          return { content }
        }

        case 'hf_render_video': {
          const quality: HyperframesQuality =
            args.quality === 'draft' ||
            args.quality === 'high' ||
            args.quality === 'standard'
              ? args.quality
              : 'standard'
          const job = this.hyperframes.startRenderJob(String(args.project_id ?? ''), {
            fps: typeof args.fps === 'number' ? args.fps : undefined,
            width: typeof args.width === 'number' ? args.width : undefined,
            height: typeof args.height === 'number' ? args.height : undefined,
            quality,
            outputName:
              typeof args.output_name === 'string' ? args.output_name : undefined,
          })
          return {
            content: [{ type: 'text', text: JSON.stringify(job, null, 2) }],
          }
        }

        case 'hf_render_status': {
          const job = this.hyperframes.getRenderJob(String(args.job_id ?? ''))
          return {
            content: [{ type: 'text', text: JSON.stringify(job, null, 2) }],
          }
        }

        case 'framer_generate_image': {
          const target: ImageGenTarget =
            args.target === 'hyperframes' || args.target === 'lemo'
              ? args.target
              : 'staged'
          const res = await this.imageGen.generateImage({
            prompt: String(args.prompt ?? ''),
            width: typeof args.width === 'number' ? args.width : undefined,
            height: typeof args.height === 'number' ? args.height : undefined,
            steps: typeof args.steps === 'number' ? args.steps : undefined,
            image: Array.isArray(args.image)
              ? args.image.map((x) => String(x))
              : undefined,
            filename: typeof args.filename === 'string' ? args.filename : undefined,
            target,
            projectId:
              typeof args.project_id === 'string' ? args.project_id : undefined,
          })
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    filename: res.filename,
                    target: res.target,
                    projectId: res.projectId,
                    targetPath: res.targetPath,
                    mimeType: res.mimeType,
                    bytes: res.bytes,
                    apiUrl: res.apiUrl,
                  },
                  null,
                  2,
                ),
              },
              {
                type: 'image',
                data: res.base64,
                mimeType: res.mimeType,
              },
            ],
          }
        }

        default:
          return {
            isError: true,
            content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          }
      }
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: error instanceof Error ? error.message : String(error),
          },
        ],
      }
    }
  }

  async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    urlPath: string,
    query: URLSearchParams,
    rawBody: Buffer,
  ): Promise<boolean> {
    if (urlPath !== '/mcp' && urlPath !== '/sse' && urlPath !== '/messages') {
      return false
    }

    this.applyCors(req, res)

    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.end()
      return true
    }

    // Legacy SSE endpoint for MCP clients using GET /sse + POST /messages
    if (urlPath === '/sse' && req.method === 'GET') {
      const sessionId = crypto.randomUUID()
      const sse = this.openSseStream(
        req,
        res,
        `event: endpoint\ndata: /messages?sessionId=${sessionId}\n\n`,
      )

      this.sseSessions.set(sessionId, res)
      req.on('close', () => {
        sse.stop()
        this.sseSessions.delete(sessionId)
      })
      return true
    }

    if (urlPath === '/messages' && req.method === 'POST') {
      const sessionId = query.get('sessionId') ?? ''
      const sseRes = this.sseSessions.get(sessionId)
      let payload: JsonRpcRequest | JsonRpcRequest[]
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as
          | JsonRpcRequest
          | JsonRpcRequest[]
      } catch {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Invalid JSON body' }))
        return true
      }

      const handlePayload = async () => {
        if (Array.isArray(payload)) {
          const responses = (
            await Promise.all(payload.map((item) => this.handleJsonRpc(item)))
          ).filter((r): r is JsonRpcResponse => r !== null)
          return responses.length > 0 ? responses : null
        }
        return this.handleJsonRpc(payload)
      }

      if (sseRes && !sseRes.writableEnded) {
        res.statusCode = 202
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ accepted: true }))
        void handlePayload().then((rpcResp) => {
          if (rpcResp !== null && !sseRes.writableEnded) {
            sseRes.write(`event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`)
          }
        })
        return true
      }

      const rpcResp = await handlePayload()
      res.statusCode = 202
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(rpcResp ?? { accepted: true }))
      return true
    }

    // Streamable HTTP Transport (/mcp)
    if (urlPath === '/mcp') {
      if (req.method === 'DELETE') {
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ closed: true }))
        return true
      }

      if (req.method === 'GET') {
        const accept = String(req.headers.accept ?? '')
        if (typeof req.headers['mcp-session-id'] === 'string') {
          res.setHeader('Mcp-Session-Id', req.headers['mcp-session-id'])
        }
        const protoVer =
          typeof req.headers['mcp-protocol-version'] === 'string'
            ? req.headers['mcp-protocol-version']
            : '2025-03-26'
        res.setHeader('MCP-Protocol-Version', protoVer)
        if (accept.includes('text/event-stream')) {
          const sse = this.openSseStream(req, res, ': streamable-http-connected\n\n')
          req.on('close', () => sse.stop())
          res.on('close', () => sse.stop())
          return true
        }

        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(
          JSON.stringify(
            {
              name: SERVER_INFO.name,
              version: SERVER_INFO.version,
              status: 'ready',
              transports: ['streamable-http (/mcp)', 'sse (/sse)'],
              tools: MCP_TOOLS.map((t) => t.name),
            },
            null,
            2,
          ),
        )
        return true
      }

      if (req.method === 'POST') {
        let parsed: JsonRpcRequest | JsonRpcRequest[]
        try {
          parsed = JSON.parse(rawBody.toString('utf8')) as
            | JsonRpcRequest
            | JsonRpcRequest[]
        } catch {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' },
            }),
          )
          return true
        }

        const sessionId =
          typeof req.headers['mcp-session-id'] === 'string'
            ? req.headers['mcp-session-id']
            : crypto.randomUUID()
        const protoVer =
          typeof req.headers['mcp-protocol-version'] === 'string'
            ? req.headers['mcp-protocol-version']
            : '2025-03-26'
        res.setHeader('Mcp-Session-Id', sessionId)
        res.setHeader('MCP-Protocol-Version', protoVer)

        const accept = String(req.headers.accept ?? '')
        const hasToolCall = Array.isArray(parsed)
          ? parsed.some((item) => item.method === 'tools/call')
          : parsed.method === 'tools/call'
        const useSseStream = hasToolCall && accept.includes('text/event-stream')

        const sse = useSseStream
          ? this.openSseStream(req, res, ': processing\n\n')
          : null
        if (sse) {
          req.on('close', () => sse.stop())
        }

        let responsePayload: JsonRpcResponse | JsonRpcResponse[] | null = null
        try {
          if (Array.isArray(parsed)) {
            const responses = (
              await Promise.all(parsed.map((item) => this.handleJsonRpc(item)))
            ).filter((r): r is JsonRpcResponse => r !== null)
            responsePayload = responses.length > 0 ? responses : null
          } else {
            responsePayload = await this.handleJsonRpc(parsed)
          }
        } finally {
          sse?.stop()
        }

        if (sse) {
          if (!res.writableEnded) {
            if (responsePayload !== null) {
              res.write(`event: message\ndata: ${JSON.stringify(responsePayload)}\n\n`)
            }
            res.end()
          }
          return true
        }

        if (responsePayload === null) {
          res.statusCode = 202
          res.end()
          return true
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(responsePayload))
        return true
      }
    }

    return false
  }

  private openSseStream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    initialFrame: string,
  ): { stop: () => void } {
    req.socket?.setTimeout(0)
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()
    res.write(initialFrame)

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n')
      }
    }, 10_000)

    return {
      stop: () => clearInterval(keepAlive),
    }
  }

  private applyCors(req: http.IncomingMessage, res: http.ServerResponse) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '*'
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version',
    )
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Mcp-Session-Id, MCP-Protocol-Version',
    )
  }
}
