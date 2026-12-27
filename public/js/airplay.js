/**
 * Streams the live HTML5 Canvas fireplace + procedural Web Audio API soundscape
 * to Apple TV / AirPlay 2 TVs via Safari's WebKit AirPlay API (keeping the
 * picker call strictly synchronous inside the user gesture), and falls back
 * gracefully to Remote Playback API or a compact TV-casting guide elsewhere.
 */
export class AirPlayController {
  constructor({ canvas, video, audio, onStateChange }) {
    this.canvas = canvas;
    this.video = video;
    this.audio = audio;
    this.onStateChange = onStateChange || (() => {});

    this.stream = null;
    this.isStreamingToTV = false;
    this.targetsAvailable = false;
    this.streamReady = false;
    this._revertTimer = null;

    this.hasWebKitAirPlay = typeof this.video.webkitShowPlaybackTargetPicker === 'function';
    this.hasRemotePlayback = Boolean(this.video.remote && typeof this.video.remote.prompt === 'function');

    this.video.disableRemotePlayback = false;
    this.video.playsInline = true;
    this.video.setAttribute('x-webkit-airplay', 'allow');
    this.video.setAttribute('airplay', 'allow');

    this._bindEvents();
  }

  _bindEvents() {
    if (this.hasWebKitAirPlay) {
      this.video.addEventListener('webkitplaybacktargetavailabilitychanged', (event) => {
        this.targetsAvailable = event.availability === 'available';
        this._emitState();
      });

      this.video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
        const wireless = Boolean(this.video.webkitCurrentPlaybackTargetIsWireless);
        this.isStreamingToTV = wireless;
        this.video.muted = !wireless;
        this.audio.setLocalOutputMuted(wireless);
        if (this._revertTimer) {
          clearTimeout(this._revertTimer);
          this._revertTimer = null;
        }
        this._emitState();
      });
    }

    if (this.hasRemotePlayback) {
      try {
        this.video.remote.addEventListener('connect', () => {
          this.isStreamingToTV = true;
          this.video.muted = false;
          this.audio.setLocalOutputMuted(true);
          this._emitState();
        });
        this.video.remote.addEventListener('disconnect', () => {
          this.isStreamingToTV = false;
          this.video.muted = true;
          this.audio.setLocalOutputMuted(false);
          this._emitState();
        });
      } catch {
        // Ignore browsers that expose remote object without event listeners
      }
    }

    window.addEventListener('focus', () => {
      if (this.hasWebKitAirPlay && !this.video.webkitCurrentPlaybackTargetIsWireless && this.audio.localMuted) {
        this.video.muted = true;
        this.audio.setLocalOutputMuted(false);
      }
    });
  }

  _emitState() {
    this.onStateChange({
      isStreamingToTV: this.isStreamingToTV,
      targetsAvailable: this.targetsAvailable,
      streamReady: this.streamReady,
      hasWebKitAirPlay: this.hasWebKitAirPlay,
      hasRemotePlayback: this.hasRemotePlayback,
    });
  }

  _prepareStreamSync() {
    if (typeof this.canvas.captureStream !== 'function') {
      return false;
    }

    // Wake AudioContext + MediaStream destination synchronously inside the user gesture
    this.audio.ensureReadySync();

    if (!this.stream) {
      const videoStream = this.canvas.captureStream(30);
      const tracks = [...videoStream.getVideoTracks()];

      const audioStream = this.audio.getMediaStream();
      if (audioStream) {
        tracks.push(...audioStream.getAudioTracks());
      }

      this.stream = new MediaStream(tracks);
      this.video.srcObject = this.stream;
    }

    this.streamReady = true;
    // Start muted first for uninterrupted autoplay handoff; unmute immediately when wireless starts
    this.video.muted = !this.isStreamingToTV;
    const playPromise = this.video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        this.video.muted = true;
        this.video.play().catch(() => {});
      });
    }

    this._emitState();
    return true;
  }

  getDiagnostics() {
    const src = this.video.srcObject;
    const videoTracks = src && typeof src.getVideoTracks === 'function' ? src.getVideoTracks() : [];
    const audioTracks = src && typeof src.getAudioTracks === 'function' ? src.getAudioTracks() : [];
    return {
      hasWebKitAirPlay: this.hasWebKitAirPlay,
      hasRemotePlayback: this.hasRemotePlayback,
      isStreamingToTV: this.isStreamingToTV,
      targetsAvailable: this.targetsAvailable,
      streamReady: this.streamReady,
      videoTracks: videoTracks.length,
      videoTrackState: videoTracks[0] ? videoTracks[0].readyState : 'none',
      audioTracks: audioTracks.length,
      audioTrackState: audioTracks[0] ? audioTracks[0].readyState : 'none',
      videoPaused: this.video.paused,
      videoMuted: this.video.muted,
    };
  }

  async openPicker() {
    const ready = this._prepareStreamSync();

    if (this.hasWebKitAirPlay && ready) {
      this.video.muted = false;
      this.audio.setLocalOutputMuted(true);
      try {
        // Call synchronously before any await so Safari preserves user gesture activation
        this.video.webkitShowPlaybackTargetPicker();
        if (this._revertTimer) clearTimeout(this._revertTimer);
        this._revertTimer = setTimeout(() => {
          if (!this.video.webkitCurrentPlaybackTargetIsWireless) {
            this.video.muted = true;
            this.audio.setLocalOutputMuted(false);
          }
        }, 15000);
        return { mode: 'airplay', streamReady: ready };
      } catch {
        this.video.muted = true;
        this.audio.setLocalOutputMuted(false);
      }
    }

    if (this.hasRemotePlayback && ready) {
      try {
        await this.video.remote.prompt();
        return { mode: 'remote', streamReady: ready };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { mode: 'cancelled', streamReady: ready };
        }
        // NotFoundError / NotSupportedError / InvalidStateError -> show friendly guide
      }
    }

    return { mode: 'fallback', streamReady: ready };
  }
}
