'use client';

export type WakeLockMode = 'native' | 'video-fallback' | 'inactive';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

/**
 * Keeps an iPhone (iOS 16.4+ Safari & Home Screen PWA) or desktop display awake while Desk Mode is active.
 * - Tier 1: Hardware Screen Wake Lock API (`navigator.wakeLock.request('screen')`)
 * - Tier 2: Silent looping 1x1 canvas-stream `<video playsinline muted>` fallback if Wake Lock is unavailable/blocked
 * Automatically re-acquires whenever the user returns to the app (`visibilitychange`).
 */
export class ScreenWakeLockController {
  private sentinel: WakeLockSentinelLike | null = null;
  private fallbackVideo: HTMLVideoElement | null = null;
  private fallbackTimer: number | null = null;
  private active = false;
  private mode: WakeLockMode = 'inactive';
  private onModeChange?: (mode: WakeLockMode) => void;

  constructor(onModeChange?: (mode: WakeLockMode) => void) {
    this.onModeChange = onModeChange;
  }

  private setMode(next: WakeLockMode) {
    if (this.mode !== next) {
      this.mode = next;
      this.onModeChange?.(next);
    }
  }

  public getMode(): WakeLockMode {
    return this.mode;
  }

  private handleVisibilityChange = () => {
    if (!this.active) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void this.acquire();
    }
  };

  private stopFallbackVideo() {
    if (this.fallbackTimer !== null) {
      window.clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.fallbackVideo) {
      try {
        this.fallbackVideo.pause();
        this.fallbackVideo.srcObject = null;
        this.fallbackVideo.remove();
      } catch {
        // ignore
      }
      this.fallbackVideo = null;
    }
  }

  private async startFallbackVideo(): Promise<boolean> {
    if (typeof document === 'undefined') return false;
    try {
      this.stopFallbackVideo();
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 2, 2);

      const capCanvas = canvas as HTMLCanvasElement & {
        captureStream?: (fps?: number) => MediaStream;
      };
      if (typeof capCanvas.captureStream !== 'function') return false;

      const stream = capCanvas.captureStream(1);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.loop = true;
      video.srcObject = stream;
      video.style.position = 'fixed';
      video.style.width = '1px';
      video.style.height = '1px';
      video.style.opacity = '0.001';
      video.style.pointerEvents = 'none';
      video.style.bottom = '0';
      video.style.left = '0';
      document.body.appendChild(video);

      await video.play();
      this.fallbackVideo = video;
      // Nudge a pixel every 10s so iOS WebKit treats the video stream as live
      let toggle = false;
      this.fallbackTimer = window.setInterval(() => {
        toggle = !toggle;
        ctx.fillStyle = toggle ? '#010101' : '#000000';
        ctx.fillRect(0, 0, 1, 1);
      }, 10000);

      this.setMode('video-fallback');
      return true;
    } catch {
      this.stopFallbackVideo();
      return false;
    }
  }

  public async acquire(): Promise<WakeLockMode> {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'inactive';
    this.active = true;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    const wakeLockApi = (navigator as unknown as { wakeLock?: { request?: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (wakeLockApi && typeof wakeLockApi.request === 'function') {
      try {
        if (this.sentinel && !this.sentinel.released) {
          this.setMode('native');
          return 'native';
        }
        const sentinel = await wakeLockApi.request('screen');
        this.sentinel = sentinel;
        this.stopFallbackVideo();
        sentinel.addEventListener?.('release', () => {
          if (this.sentinel === sentinel) {
            this.sentinel = null;
            if (this.active && document.visibilityState === 'visible') {
              void this.acquire();
            } else if (!this.active) {
              this.setMode('inactive');
            }
          }
        });
        this.setMode('native');
        return 'native';
      } catch {
        // Fall through to silent looping video keep-awake
      }
    }

    const ok = await this.startFallbackVideo();
    if (!ok) {
      this.setMode('inactive');
    }
    return this.mode;
  }

  public async release(): Promise<void> {
    this.active = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // ignore
      }
      this.sentinel = null;
    }
    this.stopFallbackVideo();
    this.setMode('inactive');
  }
}
