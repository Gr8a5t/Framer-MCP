export type RigMove =
  | 'idle'
  | 'talk'
  | 'blink'
  | 'wave'
  | 'point'
  | 'shrug'
  | 'jump'

export const VALID_RIG_MOVES: readonly RigMove[] = [
  'idle',
  'talk',
  'blink',
  'wave',
  'point',
  'shrug',
  'jump',
] as const

export interface RigCue {
  move: RigMove
  start: number
  duration: number
  intensity?: number
}

export interface RigParts {
  head?: string
  torso?: string
  armL?: string
  forearmL?: string
  armR?: string
  forearmR?: string
  legL?: string
  legR?: string
}

export interface RigConfig {
  compositionId?: string
  duration: number
  cues: RigCue[]
  parts?: RigParts
  scale?: number
  x?: number
  y?: number
  accentColor?: string
  skinColor?: string
  suitColor?: string
}

export function buildRigCss(): string {
  return `/* Deterministic Seekable Character Rig for HyperFrames */
.hf-rig-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.hf-rig-root {
  position: absolute;
  left: 50%;
  bottom: 10%;
  width: 260px;
  height: 440px;
  transform-origin: 50% 100%;
  will-change: transform;
}

.hf-rig-shadow {
  position: absolute;
  left: 50%;
  bottom: 8%;
  width: 180px;
  height: 28px;
  margin-left: -90px;
  border-radius: 50%;
  background: radial-gradient(ellipse at center, rgba(0, 0, 0, 0.42) 0%, rgba(0, 0, 0, 0) 72%);
  will-change: transform, opacity;
}

.hf-joint {
  position: absolute;
  transform-origin: 50% 0%;
  will-change: transform;
}

.hf-part-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.hf-rig-body {
  left: 80px;
  top: 150px;
  width: 100px;
  height: 140px;
  transform-origin: 50% 85%;
}

.hf-rig-torso-shape {
  width: 100%;
  height: 100%;
  border-radius: 26px 26px 20px 20px;
  background: var(--hf-suit-color, #2563eb);
  box-shadow: inset 0 -10px 0 rgba(0, 0, 0, 0.16);
  position: relative;
}

.hf-rig-torso-badge {
  position: absolute;
  left: 50%;
  top: 28px;
  width: 34px;
  height: 34px;
  margin-left: -17px;
  border-radius: 50%;
  background: var(--hf-accent-color, #38bdf8);
  opacity: 0.9;
}

.hf-rig-head {
  left: 5px;
  top: -102px;
  width: 90px;
  height: 96px;
  transform-origin: 50% 90%;
}

.hf-rig-head-shape {
  width: 100%;
  height: 100%;
  border-radius: 44px 44px 36px 36px;
  background: var(--hf-skin-color, #fde68a);
  box-shadow: inset 0 -8px 0 rgba(0, 0, 0, 0.08);
  position: relative;
}

.hf-rig-eye {
  position: absolute;
  top: 34px;
  width: 14px;
  height: 16px;
  border-radius: 50%;
  background: #0f172a;
  transform-origin: 50% 50%;
}

.hf-rig-eye.is-left { left: 22px; }
.hf-rig-eye.is-right { right: 22px; }

.hf-rig-mouth {
  position: absolute;
  left: 50%;
  bottom: 18px;
  width: 26px;
  height: 8px;
  margin-left: -13px;
  border-radius: 0 0 14px 14px;
  background: #991b1b;
  transform-origin: 50% 25%;
}

.hf-rig-arm-l {
  left: -24px;
  top: 10px;
  width: 26px;
  height: 76px;
  transform-origin: 50% 10px;
}

.hf-rig-arm-r {
  right: -24px;
  top: 10px;
  width: 26px;
  height: 76px;
  transform-origin: 50% 10px;
}

.hf-rig-forearm {
  left: 0;
  top: 64px;
  width: 26px;
  height: 70px;
  transform-origin: 50% 8px;
}

.hf-rig-limb-shape {
  width: 100%;
  height: 100%;
  border-radius: 13px;
  background: var(--hf-suit-color, #2563eb);
  box-shadow: inset 0 -4px 0 rgba(0, 0, 0, 0.14);
}

.hf-rig-hand {
  position: absolute;
  left: 2px;
  bottom: -14px;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--hf-skin-color, #fde68a);
}

.hf-rig-leg-l {
  left: 14px;
  top: 128px;
  width: 30px;
  height: 130px;
  transform-origin: 50% 8px;
}

.hf-rig-leg-r {
  right: 14px;
  top: 128px;
  width: 30px;
  height: 130px;
  transform-origin: 50% 8px;
}

.hf-rig-leg-shape {
  width: 100%;
  height: 100%;
  border-radius: 14px;
  background: #1e293b;
}

.hf-rig-foot {
  position: absolute;
  left: -4px;
  bottom: -8px;
  width: 40px;
  height: 18px;
  border-radius: 10px 14px 6px 6px;
  background: #0f172a;
}
`
}

export function buildRigJs(config: RigConfig): string {
  const safeConfig = JSON.stringify(
    {
      compositionId: config.compositionId || 'root',
      duration: config.duration,
      cues: config.cues,
      parts: config.parts || {},
      scale: config.scale ?? 1,
      x: config.x ?? 0,
      y: config.y ?? 0,
      accentColor: config.accentColor || '#38bdf8',
      skinColor: config.skinColor || '#fde68a',
      suitColor: config.suitColor || '#2563eb',
    },
    null,
    2,
  )

  return `// Deterministic, seekable jointed character rig for HyperFrames
(function () {
  const CFG = ${safeConfig};

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const smoothstep = (edge0, edge1, x) => {
    if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
    const u = clamp01((x - edge0) / (edge1 - edge0));
    return u * u * (3 - 2 * u);
  };

  function cueEnvelope(t, start, duration, fade) {
    if (duration <= 0) return 0;
    const f = Math.min(fade, duration * 0.35);
    const end = start + duration;
    if (t < start || t > end) return 0;
    const fadeIn = f > 0 ? smoothstep(start, start + f, t) : 1;
    const fadeOut = f > 0 ? 1 - smoothstep(end - f, end, t) : 1;
    return fadeIn * fadeOut;
  }

  function evaluatePose(t) {
    // Baseline idle motion (purely deterministic function of t)
    const breath = Math.sin(t * Math.PI * 1.0);
    const sway = Math.sin(t * Math.PI * 0.5);

    const pose = {
      rootX: CFG.x,
      rootY: CFG.y,
      scaleX: CFG.scale,
      scaleY: CFG.scale,
      shadowScale: 1,
      shadowOpacity: 1,
      bodyY: breath * 3.5,
      bodyRot: sway * 1.8,
      headRot: -sway * 1.5 + Math.sin(t * 1.7) * 1.2,
      headY: breath * 1.5,
      eyeScaleY: 1,
      mouthScaleY: 0.45,
      mouthScaleX: 1,
      armLRot: 8 + sway * 3,
      forearmLRot: -8 + breath * 2,
      armRRot: -8 - sway * 3,
      forearmRRot: 8 - breath * 2,
      legLRot: -sway * 1.5,
      legRRot: sway * 1.5,
    };

    // Automatic periodic deterministic blink every ~3.4s
    const blinkCycle = t % 3.4;
    if (blinkCycle >= 3.18 && blinkCycle <= 3.36) {
      const u = (blinkCycle - 3.18) / 0.18;
      pose.eyeScaleY = Math.max(0.08, 1 - Math.sin(u * Math.PI) * 0.92);
    }

    for (const cue of CFG.cues) {
      const k = cueEnvelope(t, cue.start, cue.duration, 0.18);
      if (k <= 0.0001) continue;
      const intensity = typeof cue.intensity === 'number' ? cue.intensity : 1;
      const localT = t - cue.start;
      const p = clamp01(localT / Math.max(0.001, cue.duration));
      const w = k * intensity;

      switch (cue.move) {
        case 'idle': {
          pose.bodyY += Math.sin(localT * 3.2) * 3 * w;
          pose.headRot += Math.sin(localT * 2.1) * 3 * w;
          break;
        }
        case 'talk': {
          // Deterministic multi-harmonic syllable cadence
          const syllable =
            0.5 +
            0.35 * Math.sin(localT * 18.0) +
            0.15 * Math.sin(localT * 31.0);
          pose.mouthScaleY = Math.max(0.35, 0.45 + syllable * 1.8 * w);
          pose.mouthScaleX = 1 - 0.12 * syllable * w;
          pose.headRot += Math.sin(localT * 6.5) * 3.2 * w;
          pose.forearmRRot -= Math.sin(localT * 4.5) * 10 * w;
          break;
        }
        case 'blink': {
          const blinkWave = Math.sin(p * Math.PI);
          pose.eyeScaleY = Math.min(pose.eyeScaleY, Math.max(0.06, 1 - blinkWave * 0.94 * w));
          break;
        }
        case 'wave': {
          pose.armRRot += (-135 - pose.armRRot) * w;
          pose.forearmRRot += (-30 + Math.sin(localT * 14.0) * 28 - pose.forearmRRot) * w;
          pose.headRot += 6 * w;
          pose.bodyRot += -4 * w;
          break;
        }
        case 'point': {
          pose.armRRot += (-82 - pose.armRRot) * w;
          pose.forearmRRot += (-12 - pose.forearmRRot) * w;
          pose.bodyRot += 5 * w;
          pose.headRot += 8 * w;
          break;
        }
        case 'shrug': {
          pose.bodyY += -8 * w;
          pose.armLRot += (36 - pose.armLRot) * w;
          pose.forearmLRot += (-88 - pose.forearmLRot) * w;
          pose.armRRot += (-36 - pose.armRRot) * w;
          pose.forearmRRot += (88 - pose.forearmRRot) * w;
          pose.headRot += Math.sin(p * Math.PI) * 10 * w;
          break;
        }
        case 'jump': {
          // Anticipation crouch (0-0.18), airborne parabola (0.18-0.82), landing squash (0.82-1)
          if (p < 0.18) {
            const c = Math.sin((p / 0.18) * Math.PI);
            pose.rootY += 16 * c * intensity;
            pose.scaleY *= 1 - 0.12 * c * intensity;
            pose.scaleX *= 1 + 0.1 * c * intensity;
          } else if (p <= 0.82) {
            const airP = (p - 0.18) / 0.64;
            const arc = 4 * airP * (1 - airP);
            pose.rootY -= 125 * arc * intensity;
            pose.scaleY *= 1 + 0.08 * arc * intensity;
            pose.scaleX *= 1 - 0.06 * arc * intensity;
            pose.shadowScale = Math.max(0.45, 1 - 0.5 * arc * intensity);
            pose.shadowOpacity = Math.max(0.3, 1 - 0.6 * arc * intensity);
            pose.armLRot += 65 * arc * intensity;
            pose.armRRot -= 65 * arc * intensity;
            pose.legLRot += 16 * arc * intensity;
            pose.legRRot -= 16 * arc * intensity;
          } else {
            const l = Math.sin(((p - 0.82) / 0.18) * Math.PI);
            pose.rootY += 18 * l * intensity;
            pose.scaleY *= 1 - 0.14 * l * intensity;
            pose.scaleX *= 1 + 0.12 * l * intensity;
          }
          break;
        }
      }
    }

    return pose;
  }

  function makePart(partUrl, fallbackClass, childHtml) {
    if (partUrl) {
      return '<img class="hf-part-img" src="' + partUrl + '" alt="" />' + (childHtml || '');
    }
    return '<div class="' + fallbackClass + '">' + (childHtml || '') + '</div>';
  }

  function mountRig() {
    const stage = document.getElementById('hf-character-stage');
    if (!stage) return null;

    stage.style.setProperty('--hf-accent-color', CFG.accentColor);
    stage.style.setProperty('--hf-skin-color', CFG.skinColor);
    stage.style.setProperty('--hf-suit-color', CFG.suitColor);

    const p = CFG.parts || {};
    stage.innerHTML =
      '<div class="hf-rig-shadow" id="hf-rig-shadow"></div>' +
      '<div class="hf-rig-root" id="hf-rig-root">' +
      '  <div class="hf-joint hf-rig-body" id="hf-rig-body">' +
      '    <div class="hf-joint hf-rig-leg-l" id="hf-rig-leg-l">' +
             makePart(p.legL, 'hf-rig-leg-shape', '<div class="hf-rig-foot"></div>') +
      '    </div>' +
      '    <div class="hf-joint hf-rig-leg-r" id="hf-rig-leg-r">' +
             makePart(p.legR, 'hf-rig-leg-shape', '<div class="hf-rig-foot"></div>') +
      '    </div>' +
      '    <div class="hf-joint hf-rig-arm-l" id="hf-rig-arm-l">' +
             makePart(p.armL, 'hf-rig-limb-shape', '') +
      '      <div class="hf-joint hf-rig-forearm" id="hf-rig-forearm-l">' +
               makePart(p.forearmL, 'hf-rig-limb-shape', '<div class="hf-rig-hand"></div>') +
      '      </div>' +
      '    </div>' +
      '    <div class="hf-joint hf-rig-arm-r" id="hf-rig-arm-r">' +
             makePart(p.armR, 'hf-rig-limb-shape', '') +
      '      <div class="hf-joint hf-rig-forearm" id="hf-rig-forearm-r">' +
               makePart(p.forearmR, 'hf-rig-limb-shape', '<div class="hf-rig-hand"></div>') +
      '      </div>' +
      '    </div>' +
           makePart(p.torso, 'hf-rig-torso-shape', '<div class="hf-rig-torso-badge"></div>') +
      '    <div class="hf-joint hf-rig-head" id="hf-rig-head">' +
             makePart(
               p.head,
               'hf-rig-head-shape',
               '<div class="hf-rig-eye is-left" id="hf-rig-eye-l"></div>' +
               '<div class="hf-rig-eye is-right" id="hf-rig-eye-r"></div>' +
               '<div class="hf-rig-mouth" id="hf-rig-mouth"></div>'
             ) +
      '    </div>' +
      '  </div>' +
      '</div>';

    const els = {
      root: document.getElementById('hf-rig-root'),
      shadow: document.getElementById('hf-rig-shadow'),
      body: document.getElementById('hf-rig-body'),
      head: document.getElementById('hf-rig-head'),
      eyeL: document.getElementById('hf-rig-eye-l'),
      eyeR: document.getElementById('hf-rig-eye-r'),
      mouth: document.getElementById('hf-rig-mouth'),
      armL: document.getElementById('hf-rig-arm-l'),
      forearmL: document.getElementById('hf-rig-forearm-l'),
      armR: document.getElementById('hf-rig-arm-r'),
      forearmR: document.getElementById('hf-rig-forearm-r'),
      legL: document.getElementById('hf-rig-leg-l'),
      legR: document.getElementById('hf-rig-leg-r'),
    };

    function applySeek(timeSeconds) {
      const t = Math.max(0, Math.min(CFG.duration, Number(timeSeconds) || 0));
      const s = evaluatePose(t);
      if (els.root) {
        els.root.style.transform =
          'translate(' + (s.rootX - 130).toFixed(2) + 'px, ' + s.rootY.toFixed(2) + 'px) scale(' +
          s.scaleX.toFixed(4) + ', ' + s.scaleY.toFixed(4) + ')';
      }
      if (els.shadow) {
        els.shadow.style.transform = 'translateX(' + s.rootX.toFixed(2) + 'px) scale(' + s.shadowScale.toFixed(4) + ')';
        els.shadow.style.opacity = String(s.shadowOpacity.toFixed(3));
      }
      if (els.body) {
        els.body.style.transform = 'translateY(' + s.bodyY.toFixed(2) + 'px) rotate(' + s.bodyRot.toFixed(2) + 'deg)';
      }
      if (els.head) {
        els.head.style.transform = 'translateY(' + s.headY.toFixed(2) + 'px) rotate(' + s.headRot.toFixed(2) + 'deg)';
      }
      if (els.eyeL) els.eyeL.style.transform = 'scaleY(' + s.eyeScaleY.toFixed(4) + ')';
      if (els.eyeR) els.eyeR.style.transform = 'scaleY(' + s.eyeScaleY.toFixed(4) + ')';
      if (els.mouth) {
        els.mouth.style.transform = 'scale(' + s.mouthScaleX.toFixed(4) + ', ' + s.mouthScaleY.toFixed(4) + ')';
      }
      if (els.armL) els.armL.style.transform = 'rotate(' + s.armLRot.toFixed(2) + 'deg)';
      if (els.forearmL) els.forearmL.style.transform = 'rotate(' + s.forearmLRot.toFixed(2) + 'deg)';
      if (els.armR) els.armR.style.transform = 'rotate(' + s.armRRot.toFixed(2) + 'deg)';
      if (els.forearmR) els.forearmR.style.transform = 'rotate(' + s.forearmRRot.toFixed(2) + 'deg)';
      if (els.legL) els.legL.style.transform = 'rotate(' + s.legLRot.toFixed(2) + 'deg)';
      if (els.legR) els.legR.style.transform = 'rotate(' + s.legRRot.toFixed(2) + 'deg)';
    }

    applySeek(0);
    window.__timelines = window.__timelines || {};
    window.__timelines[CFG.compositionId] = {
      seek: applySeek,
      pause: function () {},
      duration: function () { return CFG.duration; },
    };
    window.hfRig = { seek: applySeek, evaluatePose: evaluatePose, config: CFG };
    return applySeek;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountRig, { once: true });
  } else {
    mountRig();
  }
})();
`
}
