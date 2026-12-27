/**
 * Sends the fireplace to an Apple TV / AirPlay 2 TV.
 *
 * A TV can only show video it can fetch from an address of its own: Safari does not send the picture of
 * a live canvas (https://bugs.webkit.org/show_bug.cgi?id=281693), just its sound. So each mood exists as
 * a recorded loop with hearth audio (assets/tv, made by tools/tv/record.js), and that is what is sent.
 * Changing the mood here changes it on the TV.
 */
const HLS = 'application/vnd.apple.mpegurl';
const RECORDED_AT = 0.72;                // master volume the loops were recorded with
const PATIENCE = 90000;                  // choosing a TV can include typing the code it shows
const streamUrl = (mood) => new URL(`assets/tv/${mood}/master.m3u8`, document.baseURI).href;

export class AirPlayController {
  constructor({ video, audio, mood, onStateChange }) {
    this.video = video;
    this.audio = audio;
    this.mood = mood;
    this.onStateChange = onStateChange || (() => {});

    this.isStreamingToTV = false;
    this.targetsAvailable = false;
    this.failed = false;
    this.failedInUse = false;            // failed after the person asked for the TV, so worth telling them
    this.stuck = false;                  // the TV took the video but does not play it
    this.muted = false;
    this.hasSound = false;               // sound comes from the video rather than from the page
    this._switchingUntil = 0;
    this._revertTimer = null;
    this._checkTimer = null;
    this._stuckTimer = null;

    this.hasWebKitAirPlay = typeof video.webkitShowPlaybackTargetPicker === 'function';
    this.hasRemotePlayback = Boolean(video.remote && typeof video.remote.prompt === 'function');
    this.canStream = Boolean(video.canPlayType(HLS)) && (this.hasWebKitAirPlay || this.hasRemotePlayback);

    video.disableRemotePlayback = false;
    video.playsInline = true;
    video.loop = true;
    video.setAttribute('x-webkit-airplay', 'allow');
    video.setAttribute('airplay', 'allow');

    if (this.canStream) this._bindEvents();
  }

  _bindEvents() {
    const { video } = this;
    if (this.hasWebKitAirPlay) {
      video.addEventListener('webkitplaybacktargetavailabilitychanged', (event) => {
        this.targetsAvailable = event.availability === 'available';
        this._emitState();
      });
      video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => this._syncTarget());
    } else {
      video.remote.addEventListener('connect', () => this._connected());
      video.remote.addEventListener('disconnect', () => this._disconnected());
    }
    video.addEventListener('error', () => {
      if (!video.getAttribute('src')) return;
      this.failed = true;
      this.failedInUse = this.hasSound;
      this._disconnected();
    });
    // Safari lets a video start by itself only after a tap has touched it once. With that done, choosing the
    // TV in Control Center rather than here brings the picture up too.
    document.addEventListener('click', () => {
      if (this.hasWebKitAirPlay && !this.hasSound && video.getAttribute('src')) video.load();
    }, { once: true });
  }

  /** Loads the stream's first moments ahead of time: Safari opens its picker only for a video it knows. */
  prepare() {
    if (this.canStream && this.hasWebKitAirPlay && !this.video.getAttribute('src')) this._load();
  }

  _load() {
    this.failed = false;
    this.failedInUse = false;
    this.video.preload = 'metadata';
    this.video.src = streamUrl(this.mood);
    this.video.load();
  }

  setMood(mood) {
    if (mood === this.mood) return;
    this.mood = mood;
    if (!this.video.getAttribute('src')) return;
    // The TV may let go for a moment between two videos: that is not the end of the show
    if (this.isStreamingToTV) this._switchingUntil = performance.now() + 4000;
    this._load();
    if (this.hasSound) this._play();
    if (this.isStreamingToTV) this._watch();
  }

  _play() {
    this.video.play()?.catch(() => {});
  }

  _syncTarget() {
    clearTimeout(this._checkTimer);
    if (this.video.webkitCurrentPlaybackTargetIsWireless) {
      this._connected();
      return;
    }
    if (!this.isStreamingToTV) return;   // still connecting
    const wait = this._switchingUntil - performance.now();
    if (wait > 0) this._checkTimer = setTimeout(() => this._syncTarget(), wait);
    else this._disconnected();
  }

  _connected() {
    clearTimeout(this._revertTimer);
    this.isStreamingToTV = true;
    this._takeSound();
    this._play();
    this._watch();
    this._emitState();
  }

  /** Speaks up when the TV accepted the video but its clock does not move. */
  _watch() {
    clearTimeout(this._stuckTimer);
    this.stuck = false;
    const from = this.video.currentTime;
    this._stuckTimer = setTimeout(() => {
      if (!this.isStreamingToTV || this.video.paused || Math.abs(this.video.currentTime - from) > 1) return;
      this.stuck = true;
      this._emitState();
    }, this.stuckAfter ?? 25000);
  }

  _disconnected() {
    clearTimeout(this._revertTimer);
    clearTimeout(this._stuckTimer);
    this.stuck = false;
    this.isStreamingToTV = false;
    this.muted = false;
    if (this.hasSound) {
      this.hasSound = false;
      this.video.pause();
      this.video.muted = true;
      this.audio.setLocalOutputMuted(false);
    }
    this._emitState();
  }

  /** The page's own sound must stop entirely: while it runs, the TV may treat it as the thing to play. */
  _takeSound() {
    this.hasSound = true;
    this.audio.setLocalOutputMuted(true);
    this.video.muted = this.muted;
    this.setVolume(this.audio.volume);
    if ('mediaSession' in navigator && typeof MediaMetadata === 'function') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'Alpine Hearth',
        artwork: [{ src: new URL('assets/bake/poster.webp', document.baseURI).href, sizes: '1600x900', type: 'image/webp' }],
      });
    }
  }

  setVolume(volume) {
    this.video.volume = Math.min(1, volume / RECORDED_AT);    // iPhones ignore this: the TV remote rules there
  }

  /** Returns whether there is sound now. */
  toggleMuted() {
    this.muted = !this.muted;
    this.video.muted = this.muted;
    return !this.muted;
  }

  _emitState() {
    this.onStateChange({
      isStreamingToTV: this.isStreamingToTV,
      targetsAvailable: this.targetsAvailable,
      failed: this.failedInUse,
      stuck: this.stuck,
      soundOn: this.hasSound ? !this.muted : this.audio.enabled,
    });
  }

  getDiagnostics() {
    const { video } = this;
    return {
      hasWebKitAirPlay: this.hasWebKitAirPlay,
      hasRemotePlayback: this.hasRemotePlayback,
      canStream: this.canStream,
      isStreamingToTV: this.isStreamingToTV,
      targetsAvailable: this.targetsAvailable,
      source: video.currentSrc,
      readyState: video.readyState,
      picture: `${video.videoWidth}x${video.videoHeight}`,
      error: video.error ? video.error.message || video.error.code : null,
      videoPaused: video.paused,
      videoMuted: video.muted,
    };
  }

  async openPicker() {
    if (!this.canStream) return { mode: 'fallback' };
    if (this.failed || !this.video.getAttribute('src')) this._load();

    if (this.hasWebKitAirPlay) {
      // Everything up to the picker stays synchronous, so Safari still sees the tap that asked for it
      const show = () => this.video.webkitShowPlaybackTargetPicker();
      if (!this.isStreamingToTV) {
        this._takeSound();
        this._play();
        this._emitState();
        clearTimeout(this._revertTimer);
        this._revertTimer = setTimeout(() => {
          if (!this.isStreamingToTV) this._disconnected();
        }, this.patience ?? PATIENCE);
      }
      try {
        if (this.video.readyState < HTMLMediaElement.HAVE_METADATA && navigator.maxTouchPoints === 0) {
          // Macs ignore the call below until the video is known; iPhones and iPads open the picker right away
          this.video.addEventListener('loadedmetadata', show, { once: true });
        }
        show();
        return { mode: 'airplay' };
      } catch {
        this._disconnected();
        return { mode: 'fallback' };
      }
    }

    this.video.muted = true;
    this._play();
    try {
      await this.video.remote.prompt();
      return { mode: 'remote' };
    } catch (err) {
      if (!this.isStreamingToTV) this.video.pause();
      return { mode: err?.name === 'AbortError' || err?.name === 'NotAllowedError' ? 'cancelled' : 'fallback' };
    }
  }
}
