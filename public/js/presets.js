export const PRESET_ORDER = ['cozy', 'blizzard', 'aurora', 'embers'];

export const PRESETS = {
  cozy: {
    id: 'cozy',
    label: 'Cozy Cabin',
    subtitle: 'Gentle snow & steady cedar warmth',
    // Fire & hearth parameters
    fireIntensity: 0.96,
    flameHeight: 1.0,
    flameTurbulence: 0.75,
    draftLean: 0.04,
    emberBedGlow: 0.95,
    fireboxSparkRate: 11,
    roomEmberDensity: 0.28,
    hearthGlowIntensity: 0.95,
    // Exterior sky, aurora, weather
    skyTop: [7, 13, 27],
    skyBottom: [18, 34, 52],
    auroraIntensity: 0.52,
    auroraSpeed: 0.55,
    auroraCurtains: 0.65,
    auroraHueShift: 0.0,
    snowCount: 95,
    snowSpeed: 0.85,
    windAngle: 0.14,
    snowStreak: 0.12,
    frostIntensity: 0.12,
    windowTintColor: [84, 178, 168],
    windowTintAlpha: 0.06,
    // Path-traced light layers
    moonlight: 0.85,
    skyFill: 0.55,
    lampGlow: 0.85,
    // Procedural audio mix
    audio: {
      rumbleGain: 0.34,
      whooshGain: 0.22,
      crackleRate: 5.2,
      popRate: 0.65,
      windGain: 0.05,
      windFreq: 340,
      windGustDepth: 0.22,
    },
  },

  blizzard: {
    id: 'blizzard',
    label: 'Blizzard Night',
    subtitle: 'Howling alpine gale & roaring hearth',
    fireIntensity: 1.38,
    flameHeight: 1.24,
    flameTurbulence: 1.35,
    draftLean: 0.22,
    emberBedGlow: 1.22,
    fireboxSparkRate: 24,
    roomEmberDensity: 0.42,
    hearthGlowIntensity: 1.22,
    skyTop: [12, 19, 32],
    skyBottom: [42, 60, 82],
    auroraIntensity: 0.18,
    auroraSpeed: 0.85,
    auroraCurtains: 0.35,
    auroraHueShift: -0.1,
    snowCount: 280,
    snowSpeed: 3.1,
    windAngle: 0.72,
    snowStreak: 1.0,
    frostIntensity: 0.68,
    windowTintColor: [160, 196, 224],
    windowTintAlpha: 0.15,
    // Path-traced light layers
    moonlight: 0.05,
    skyFill: 0.8,
    lampGlow: 1.0,
    audio: {
      rumbleGain: 0.46,
      whooshGain: 0.36,
      crackleRate: 8.5,
      popRate: 1.2,
      windGain: 0.42,
      windFreq: 540,
      windGustDepth: 0.78,
    },
  },

  aurora: {
    id: 'aurora',
    label: 'Aurora Surge',
    subtitle: 'Vivid northern curtains & tranquil flame',
    fireIntensity: 0.82,
    flameHeight: 0.88,
    flameTurbulence: 0.58,
    draftLean: -0.04,
    emberBedGlow: 0.84,
    fireboxSparkRate: 8,
    roomEmberDensity: 0.35,
    hearthGlowIntensity: 0.78,
    skyTop: [5, 11, 28],
    skyBottom: [14, 48, 62],
    auroraIntensity: 1.42,
    auroraSpeed: 1.18,
    auroraCurtains: 1.25,
    auroraHueShift: 0.68,
    snowCount: 42,
    snowSpeed: 0.52,
    windAngle: 0.08,
    snowStreak: 0.05,
    frostIntensity: 0.08,
    windowTintColor: [72, 228, 178],
    windowTintAlpha: 0.16,
    // Path-traced light layers
    moonlight: 0.3,
    skyFill: 1.0,
    lampGlow: 0.55,
    audio: {
      rumbleGain: 0.26,
      whooshGain: 0.16,
      crackleRate: 3.4,
      popRate: 0.42,
      windGain: 0.08,
      windFreq: 410,
      windGustDepth: 0.35,
    },
  },

  embers: {
    id: 'embers',
    label: 'Floating Embers',
    subtitle: 'Deep glowing coals & drifting golden sparks',
    fireIntensity: 0.68,
    flameHeight: 0.76,
    flameTurbulence: 0.48,
    draftLean: -0.02,
    emberBedGlow: 1.42,
    fireboxSparkRate: 28,
    roomEmberDensity: 1.35,
    hearthGlowIntensity: 1.12,
    skyTop: [10, 10, 22],
    skyBottom: [24, 24, 40],
    auroraIntensity: 0.42,
    auroraSpeed: 0.42,
    auroraCurtains: 0.55,
    auroraHueShift: 0.22,
    snowCount: 55,
    snowSpeed: 0.45,
    windAngle: 0.05,
    snowStreak: 0.04,
    frostIntensity: 0.16,
    windowTintColor: [110, 146, 178],
    windowTintAlpha: 0.07,
    // Path-traced light layers
    moonlight: 0.7,
    skyFill: 0.45,
    lampGlow: 0.7,
    audio: {
      rumbleGain: 0.28,
      whooshGain: 0.14,
      crackleRate: 10.5,
      popRate: 1.05,
      windGain: 0.03,
      windFreq: 290,
      windGustDepth: 0.15,
    },
  },
};

export function clonePresetState(preset) {
  return {
    fireIntensity: preset.fireIntensity,
    flameHeight: preset.flameHeight,
    flameTurbulence: preset.flameTurbulence,
    draftLean: preset.draftLean,
    emberBedGlow: preset.emberBedGlow,
    fireboxSparkRate: preset.fireboxSparkRate,
    roomEmberDensity: preset.roomEmberDensity,
    hearthGlowIntensity: preset.hearthGlowIntensity,
    skyTop: [...preset.skyTop],
    skyBottom: [...preset.skyBottom],
    auroraIntensity: preset.auroraIntensity,
    auroraSpeed: preset.auroraSpeed,
    auroraCurtains: preset.auroraCurtains,
    auroraHueShift: preset.auroraHueShift,
    snowCount: preset.snowCount,
    snowSpeed: preset.snowSpeed,
    windAngle: preset.windAngle,
    snowStreak: preset.snowStreak,
    frostIntensity: preset.frostIntensity,
    windowTintColor: [...preset.windowTintColor],
    windowTintAlpha: preset.windowTintAlpha,
    moonlight: preset.moonlight,
    skyFill: preset.skyFill,
    lampGlow: preset.lampGlow,
    audio: { ...preset.audio },
  };
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function lerpPresetState(current, target, t) {
  current.fireIntensity = lerp(current.fireIntensity, target.fireIntensity, t);
  current.flameHeight = lerp(current.flameHeight, target.flameHeight, t);
  current.flameTurbulence = lerp(current.flameTurbulence, target.flameTurbulence, t);
  current.draftLean = lerp(current.draftLean, target.draftLean, t);
  current.emberBedGlow = lerp(current.emberBedGlow, target.emberBedGlow, t);
  current.fireboxSparkRate = lerp(current.fireboxSparkRate, target.fireboxSparkRate, t);
  current.roomEmberDensity = lerp(current.roomEmberDensity, target.roomEmberDensity, t);
  current.hearthGlowIntensity = lerp(current.hearthGlowIntensity, target.hearthGlowIntensity, t);
  for (let i = 0; i < 3; i++) {
    current.skyTop[i] = lerp(current.skyTop[i], target.skyTop[i], t);
    current.skyBottom[i] = lerp(current.skyBottom[i], target.skyBottom[i], t);
    current.windowTintColor[i] = lerp(current.windowTintColor[i], target.windowTintColor[i], t);
  }
  current.auroraIntensity = lerp(current.auroraIntensity, target.auroraIntensity, t);
  current.auroraSpeed = lerp(current.auroraSpeed, target.auroraSpeed, t);
  current.auroraCurtains = lerp(current.auroraCurtains, target.auroraCurtains, t);
  current.auroraHueShift = lerp(current.auroraHueShift, target.auroraHueShift, t);
  current.snowCount = lerp(current.snowCount, target.snowCount, t);
  current.snowSpeed = lerp(current.snowSpeed, target.snowSpeed, t);
  current.windAngle = lerp(current.windAngle, target.windAngle, t);
  current.snowStreak = lerp(current.snowStreak, target.snowStreak, t);
  current.frostIntensity = lerp(current.frostIntensity, target.frostIntensity, t);
  current.windowTintAlpha = lerp(current.windowTintAlpha, target.windowTintAlpha, t);
  current.moonlight = lerp(current.moonlight, target.moonlight, t);
  current.skyFill = lerp(current.skyFill, target.skyFill, t);
  current.lampGlow = lerp(current.lampGlow, target.lampGlow, t);

  current.audio.rumbleGain = lerp(current.audio.rumbleGain, target.audio.rumbleGain, t);
  current.audio.whooshGain = lerp(current.audio.whooshGain, target.audio.whooshGain, t);
  current.audio.crackleRate = lerp(current.audio.crackleRate, target.audio.crackleRate, t);
  current.audio.popRate = lerp(current.audio.popRate, target.audio.popRate, t);
  current.audio.windGain = lerp(current.audio.windGain, target.audio.windGain, t);
  current.audio.windFreq = lerp(current.audio.windFreq, target.audio.windFreq, t);
  current.audio.windGustDepth = lerp(current.audio.windGustDepth, target.audio.windGustDepth, t);
}
