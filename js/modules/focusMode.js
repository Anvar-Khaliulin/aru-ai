/*
---ARU-LAB.SPACE---ALMATY---2026---
Mobile OLED Focus Mode: minimalist monochrome clock/date/weather, focus timer with
automatic breaks, 1-minute updates, pixel-shift burn-in guard, Wake Lock, and
gravity-based orientation handling for orientation-locked phones.
*/
import { aruGlobalState as state } from './aruState.js';
import { Tools } from './tools.js';

const PIXEL_SHIFT_PATH = [
    [0, 0], [6, -4], [12, 0], [8, 6],
    [0, 10], [-8, 6], [-12, 0], [-6, -4],
    [0, -10], [6, -8], [-6, -8], [0, -2]
];

const WEATHER_REFRESH_MS = 30 * 60 * 1000;
const SENSOR_THROTTLE_MS = 250;
const ORIENT_DWELL_MS = 650;
const ROTATION_MODES = ['auto', 'portrait', 'cw90', 'ccw90'];

export const FocusMode = {
    app: null,
    active: false,
    _root: null,
    _prevTheme: 'light',
    _wakeLock: null,
    _muted: false,
    _audioCtx: null,

    // Orientation state
    _rotationMode: 'auto', // 'auto' | 'portrait' | 'cw90' | 'ccw90'
    _detectedOrient: 'portrait', // 'portrait' | 'cw90' | 'ccw90'
    _pendingOrient: null,
    _pendingOrientSince: 0,
    _lastSensorAt: 0,
    _seenMotionGravity: false,

    // Timer / schedule state
    _phase: 'setup', // 'setup' | 'running' | 'paused' | 'done'
    _durationMin: 25,
    _schedule: [],
    _stepIndex: 0,
    _stepRemainingMs: 0,
    _stepEndMs: 0,

    // Weather cache state
    _weather: null,

    // Burn-in shift state
    _minuteCount: 0,
    _shiftIndex: 0,

    // Timers
    _minuteTimer: null,
    _phaseTimer: null,
    _weatherTimer: null,
    _flashTimers: [],

    // Bound listeners
    _onMotionBound: null,
    _onOrientBound: null,
    _onResizeBound: null,
    _onVisChangeBound: null,
    _onKeyDownBound: null,

    init(appInstance) {
        this.app = appInstance;
        if (typeof window !== 'undefined') {
            window.FocusMode = this;
        }
    },

    t(key, fallback = '') {
        return (state.translations && state.translations[key]) || fallback || key;
    },

    _isIOS() {
        if (typeof navigator === 'undefined') return false;
        const ua = navigator.userAgent || '';
        return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    },

    buildSchedule(totalMinutes) {
        const raw = Number(totalMinutes) || 25;
        const rounded = Math.round(raw / 5) * 5;
        const total = Math.max(5, Math.min(60, rounded));

        if (total <= 20) {
            return [{ type: 'work', minutes: total }];
        }
        if (total >= 60) {
            return [
                { type: 'work', minutes: 20 },
                { type: 'break', minutes: 5 },
                { type: 'work', minutes: 20 },
                { type: 'break', minutes: 5 },
                { type: 'work', minutes: 20 }
            ];
        }
        const first = Math.ceil(total / 2);
        const second = total - first;
        return [
            { type: 'work', minutes: first },
            { type: 'break', minutes: 5 },
            { type: 'work', minutes: second }
        ];
    },

    detectOrientationFromGravity(ax, ay, az, isIOS = false) {
        const xNum = Number(ax);
        const yNum = Number(ay);
        const zNum = Number(az) || 0;
        if (!Number.isFinite(xNum) || !Number.isFinite(yNum)) return null;

        // Normalize gravity vector so both iOS Safari and Android Chrome agree on rotation sign.
        const gx = isIOS ? -xNum : xNum;
        const gy = isIOS ? -yNum : yNum;

        // Ignore when the phone rests flat on a table.
        if (Math.abs(zNum) > 8.2 && Math.hypot(gx, gy) < 3.5) {
            return null;
        }
        if (Math.abs(gx) > 6.0 && Math.abs(gx) > Math.abs(gy) * 1.35) {
            return gx > 0 ? 'cw90' : 'ccw90';
        }
        if (Math.abs(gy) > 6.0 && Math.abs(gy) > Math.abs(gx) * 1.35) {
            return 'portrait';
        }
        return null;
    },

    _detectOrientationFromEuler(beta, gamma) {
        const b = Number(beta);
        const g = Number(gamma);
        if (!Number.isFinite(b) || !Number.isFinite(g)) return null;
        if (Math.abs(b) < 22 && Math.abs(g) < 22) return null; // flat
        if (Math.abs(g) > 45 && Math.abs(b) < 40) {
            return g < 0 ? 'cw90' : 'ccw90';
        }
        if (Math.abs(b) > 50 && Math.abs(g) < 35) {
            return 'portrait';
        }
        return null;
    },

    enter() {
        if (this.active) return;
        if (document.body.classList.contains('aru-desktop-mode')) return;

        // Perform gesture-gated calls synchronously before any async work.
        this._requestFullscreen();
        this._requestMotionPermissions();
        this._primeAudio();

        this._prevTheme = state.theme || 'light';
        this.active = true;
        this._rotationMode = 'auto';
        this._detectedOrient = 'portrait';
        this._pendingOrient = null;
        this._pendingOrientSince = 0;
        this._lastSensorAt = 0;
        this._seenMotionGravity = false;
        this._phase = 'setup';
        this._schedule = this.buildSchedule(this._durationMin);
        this._stepIndex = 0;
        this._stepRemainingMs = 0;
        this._stepEndMs = 0;
        this._minuteCount = 0;
        this._shiftIndex = 0;

        this._applyPureBlackTheme();
        this._mount();
        this._applyOrientationLayout();
        this._render();
        this._acquireWakeLock();
        this._bindEvents();
        this._loadWeather(false);
        this._weatherTimer = setInterval(() => this._loadWeather(false), WEATHER_REFRESH_MS);
        this._scheduleMinuteTick();
    },

    exit() {
        if (!this.active) return;
        this.active = false;

        this._clearTimers();
        this._unbindEvents();
        this._releaseWakeLock();

        if (document.fullscreenElement || document.webkitFullscreenElement) {
            const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
            if (exitFs) {
                try {
                    const res = exitFs.call(document);
                    if (res && typeof res.catch === 'function') res.catch(() => {});
                } catch (_) {}
            }
        }

        if (this._root) {
            this._root.remove();
            this._root = null;
        }
        document.body.classList.remove('aru-focus-mode');

        const restore = this.app?.applyTheme;
        if (typeof restore === 'function') {
            restore(this._prevTheme);
        } else {
            document.documentElement.className = this._prevTheme === 'dark' ? 'dark' : 'light';
        }
    },

    _applyPureBlackTheme() {
        document.documentElement.className = 'dark';
        const lightSheet = document.getElementById('hljs-theme-light');
        const darkSheet = document.getElementById('hljs-theme-dark');
        if (lightSheet) lightSheet.disabled = true;
        if (darkSheet) darkSheet.disabled = false;

        const tc = document.getElementById('meta-theme-color') || document.querySelector('meta[name="theme-color"]');
        const ms = document.getElementById('meta-ms-nav-color') || document.querySelector('meta[name="msapplication-navbutton-color"]');
        const ap = document.getElementById('meta-apple-status-bar') || document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
        if (tc) tc.setAttribute('content', '#000000');
        if (ms) ms.setAttribute('content', '#000000');
        if (ap) ap.setAttribute('content', 'black-translucent');
    },

    _requestFullscreen() {
        const docEl = document.documentElement;
        const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
        if (!req || document.fullscreenElement || document.webkitFullscreenElement) return;
        try {
            let res;
            try {
                res = req.call(docEl, { navigationUI: 'hide' });
            } catch (_) {
                res = req.call(docEl);
            }
            if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch (_) {}
    },

    _requestMotionPermissions() {
        try {
            if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
                DeviceMotionEvent.requestPermission().catch(() => {});
            }
        } catch (_) {}
        try {
            if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
                DeviceOrientationEvent.requestPermission().catch(() => {});
            }
        } catch (_) {}
    },

    _primeAudio() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!this._audioCtx) this._audioCtx = new Ctx();
            if (this._audioCtx.state === 'suspended') {
                this._audioCtx.resume().catch(() => {});
            }
        } catch (_) {}
    },

    async _acquireWakeLock() {
        if (!this.active) return;
        try {
            if (!('wakeLock' in navigator) || !navigator.wakeLock?.request) return;
            if (this._wakeLock && !this._wakeLock.released) return;
            const lock = await navigator.wakeLock.request('screen');
            if (!this.active) {
                try { await lock.release(); } catch (_) {}
                return;
            }
            this._wakeLock = lock;
            lock.addEventListener('release', () => {
                if (this._wakeLock === lock) this._wakeLock = null;
            });
        } catch (_) {}
    },

    _releaseWakeLock() {
        const lock = this._wakeLock;
        this._wakeLock = null;
        if (lock && !lock.released) {
            try {
                const res = lock.release();
                if (res && typeof res.catch === 'function') res.catch(() => {});
            } catch (_) {}
        }
    },

    _clearTimers() {
        if (this._minuteTimer) { clearTimeout(this._minuteTimer); this._minuteTimer = null; }
        if (this._phaseTimer) { clearTimeout(this._phaseTimer); this._phaseTimer = null; }
        if (this._weatherTimer) { clearInterval(this._weatherTimer); this._weatherTimer = null; }
        while (this._flashTimers.length) {
            clearTimeout(this._flashTimers.pop());
        }
    },

    _bindEvents() {
        const isIOS = this._isIOS();

        this._onMotionBound = (e) => {
            if (!this.active || this._rotationMode !== 'auto') return;
            const now = Date.now();
            if (now - this._lastSensorAt < SENSOR_THROTTLE_MS) return;
            this._lastSensorAt = now;

            const acc = e.accelerationIncludingGravity;
            if (!acc || (acc.x === null && acc.y === null)) return;
            this._seenMotionGravity = true;

            const candidate = this.detectOrientationFromGravity(acc.x, acc.y, acc.z, isIOS);
            this._confirmOrientationCandidate(candidate, now);
        };

        this._onOrientBound = (e) => {
            if (!this.active || this._rotationMode !== 'auto' || this._seenMotionGravity) return;
            const now = Date.now();
            if (now - this._lastSensorAt < SENSOR_THROTTLE_MS) return;
            this._lastSensorAt = now;

            const candidate = this._detectOrientationFromEuler(e.beta, e.gamma);
            this._confirmOrientationCandidate(candidate, now);
        };

        this._onResizeBound = () => {
            if (!this.active) return;
            this._applyOrientationLayout();
        };

        this._onVisChangeBound = () => {
            if (!this.active) return;
            if (document.visibilityState === 'visible') {
                this._acquireWakeLock();
                if (this._phase === 'running') {
                    this._checkPhaseDue();
                }
                this._scheduleMinuteTick();
                this._render();
            }
        };

        this._onKeyDownBound = (e) => {
            if (this.active && e.key === 'Escape') {
                e.preventDefault();
                this.exit();
            }
        };

        window.addEventListener('devicemotion', this._onMotionBound, { passive: true });
        window.addEventListener('deviceorientation', this._onOrientBound, { passive: true });
        window.addEventListener('resize', this._onResizeBound, { passive: true });
        window.addEventListener('orientationchange', this._onResizeBound, { passive: true });
        document.addEventListener('visibilitychange', this._onVisChangeBound);
        document.addEventListener('keydown', this._onKeyDownBound, true);
    },

    _unbindEvents() {
        if (this._onMotionBound) window.removeEventListener('devicemotion', this._onMotionBound);
        if (this._onOrientBound) window.removeEventListener('deviceorientation', this._onOrientBound);
        if (this._onResizeBound) {
            window.removeEventListener('resize', this._onResizeBound);
            window.removeEventListener('orientationchange', this._onResizeBound);
        }
        if (this._onVisChangeBound) document.removeEventListener('visibilitychange', this._onVisChangeBound);
        if (this._onKeyDownBound) document.removeEventListener('keydown', this._onKeyDownBound, true);
        this._onMotionBound = null;
        this._onOrientBound = null;
        this._onResizeBound = null;
        this._onVisChangeBound = null;
        this._onKeyDownBound = null;
    },

    _confirmOrientationCandidate(candidate, now) {
        if (!candidate || candidate === this._detectedOrient) {
            this._pendingOrient = null;
            this._pendingOrientSince = 0;
            return;
        }
        if (this._pendingOrient !== candidate) {
            this._pendingOrient = candidate;
            this._pendingOrientSince = now;
            return;
        }
        if (now - this._pendingOrientSince >= ORIENT_DWELL_MS) {
            this._detectedOrient = candidate;
            this._pendingOrient = null;
            this._pendingOrientSince = 0;
            this._applyOrientationLayout();
        }
    },

    _applyOrientationLayout() {
        if (!this._root) return;
        const nativeLandscape = window.innerWidth > window.innerHeight;
        let appliedOrient = 'portrait';
        let layout = 'portrait';

        if (this._rotationMode === 'auto') {
            if (nativeLandscape) {
                // OS already rotated the viewport: avoid double-rotating the canvas.
                appliedOrient = 'native-landscape';
                layout = 'landscape';
            } else {
                appliedOrient = this._detectedOrient;
                layout = this._detectedOrient === 'portrait' ? 'portrait' : 'landscape';
            }
        } else {
            appliedOrient = this._rotationMode;
            layout = this._rotationMode === 'portrait' ? 'portrait' : 'landscape';
            if (nativeLandscape && (this._rotationMode === 'cw90' || this._rotationMode === 'ccw90')) {
                appliedOrient = 'native-landscape';
            }
        }

        this._root.dataset.orient = appliedOrient;
        this._root.dataset.layout = layout;
    },

    cycleRotationMode() {
        const idx = ROTATION_MODES.indexOf(this._rotationMode);
        this._rotationMode = ROTATION_MODES[(idx + 1) % ROTATION_MODES.length];
        if (this._rotationMode === 'auto') {
            this._requestMotionPermissions();
        }
        this._applyOrientationLayout();
        this._render();
    },

    toggleMute() {
        this._muted = !this._muted;
        if (!this._muted) this._primeAudio();
        this._render();
    },

    setDuration(minutes) {
        const clamped = Math.max(5, Math.min(60, Math.round((Number(minutes) || 25) / 5) * 5));
        this._durationMin = clamped;
        this._schedule = this.buildSchedule(clamped);
        if (this._phase === 'setup') {
            this._renderFocusPane();
        }
    },

    adjustDuration(delta) {
        this.setDuration(this._durationMin + delta);
        const slider = this._root?.querySelector('#fm-duration-slider');
        if (slider) slider.value = String(this._durationMin);
    },

    startTimer() {
        this._primeAudio();
        this._schedule = this.buildSchedule(this._durationMin);
        this._stepIndex = 0;
        const first = this._schedule[0];
        this._stepRemainingMs = first.minutes * 60000;
        this._stepEndMs = Date.now() + this._stepRemainingMs;
        this._phase = 'running';
        this._schedulePhaseTimer();
        this._render();
    },

    togglePause() {
        if (this._phase === 'running') {
            this._stepRemainingMs = Math.max(0, this._stepEndMs - Date.now());
            this._stepEndMs = 0;
            if (this._phaseTimer) { clearTimeout(this._phaseTimer); this._phaseTimer = null; }
            this._phase = 'paused';
            this._render();
        } else if (this._phase === 'paused') {
            this._stepEndMs = Date.now() + Math.max(1000, this._stepRemainingMs);
            this._phase = 'running';
            this._schedulePhaseTimer();
            this._render();
        }
    },

    skipBreak() {
        const cur = this._schedule[this._stepIndex];
        if (!cur || cur.type !== 'break') return;
        this._advanceStep({ signal: false });
    },

    resetTimer() {
        if (this._phaseTimer) { clearTimeout(this._phaseTimer); this._phaseTimer = null; }
        this._phase = 'setup';
        this._stepIndex = 0;
        this._stepRemainingMs = 0;
        this._stepEndMs = 0;
        this._schedule = this.buildSchedule(this._durationMin);
        this._render();
    },

    _schedulePhaseTimer() {
        if (this._phaseTimer) { clearTimeout(this._phaseTimer); this._phaseTimer = null; }
        if (this._phase !== 'running') return;
        const delay = Math.max(50, this._stepEndMs - Date.now());
        this._phaseTimer = setTimeout(() => this._checkPhaseDue(), delay);
    },

    _checkPhaseDue() {
        if (!this.active || this._phase !== 'running') return;
        if (Date.now() >= this._stepEndMs - 50) {
            this._advanceStep({ signal: true });
        } else {
            this._schedulePhaseTimer();
        }
    },

    _advanceStep({ signal = true } = {}) {
        if (this._phaseTimer) { clearTimeout(this._phaseTimer); this._phaseTimer = null; }
        const nextIdx = this._stepIndex + 1;
        if (nextIdx >= this._schedule.length) {
            this._phase = 'done';
            this._stepRemainingMs = 0;
            this._stepEndMs = 0;
            if (signal) this._signalPhaseTransition(true);
            this._render();
            return;
        }
        this._stepIndex = nextIdx;
        const next = this._schedule[nextIdx];
        this._stepRemainingMs = next.minutes * 60000;
        this._stepEndMs = Date.now() + this._stepRemainingMs;
        this._phase = 'running';
        if (signal) this._signalPhaseTransition(false);
        this._schedulePhaseTimer();
        this._render();
    },

    _signalPhaseTransition(isDone = false) {
        // 1. Soft Web Audio tone
        if (!this._muted && this._audioCtx) {
            try {
                const ctx = this._audioCtx;
                if (ctx.state === 'suspended') ctx.resume().catch(() => {});
                const now = ctx.currentTime;
                const notes = isDone ? [523.25, 659.25, 783.99] : [440, 587.33];
                notes.forEach((freq, i) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(freq, now + i * 0.22);
                    gain.gain.setValueAtTime(0.0001, now + i * 0.22);
                    gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.22 + 0.04);
                    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.22 + 0.55);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + i * 0.22);
                    osc.stop(now + i * 0.22 + 0.6);
                });
            } catch (_) {}
        }

        // 2. Vibration
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate(isDone ? [160, 90, 160, 90, 220] : [120, 80, 120]);
            }
        } catch (_) {}

        // 3. Double white screen flash (backup when phone is muted and vibration is off)
        const flashEl = this._root?.querySelector('.fm-flash');
        if (flashEl) {
            while (this._flashTimers.length) clearTimeout(this._flashTimers.pop());
            flashEl.classList.add('is-lit');
            this._flashTimers.push(
                setTimeout(() => flashEl.classList.remove('is-lit'), 180),
                setTimeout(() => flashEl.classList.add('is-lit'), 380),
                setTimeout(() => flashEl.classList.remove('is-lit'), 560)
            );
        }
    },

    _scheduleMinuteTick() {
        if (this._minuteTimer) { clearTimeout(this._minuteTimer); this._minuteTimer = null; }
        if (!this.active) return;
        const now = new Date();
        const msToNextMin = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 40;
        this._minuteTimer = setTimeout(() => {
            if (!this.active) return;
            this._minuteCount++;
            if (this._minuteCount % 4 === 0) {
                this._shiftIndex = (this._shiftIndex + 1) % PIXEL_SHIFT_PATH.length;
                const [sx, sy] = PIXEL_SHIFT_PATH[this._shiftIndex];
                this._root?.style.setProperty('--fm-shift-x', `${sx}px`);
                this._root?.style.setProperty('--fm-shift-y', `${sy}px`);
            }
            if (this._phase === 'running') {
                this._checkPhaseDue();
            }
            this._renderClockAndWeather();
            if (this._phase === 'running') {
                this._renderFocusPane();
            }
            this._scheduleMinuteTick();
        }, Math.max(500, msToNextMin));
    },

    async _loadWeather(force = false) {
        const city = String(state.userSettings?.dashboard_weather_city || 'Almaty').trim() || 'Almaty';
        try {
            const data = await Tools.fetchWeatherData(city, { force });
            if (!this.active) return;
            this._weather = data;
            this._renderClockAndWeather();
        } catch (_) {}
    },

    _weatherMeta(code, isDay = true) {
        const c = Number(code) || 0;
        if (c === 0 || c === 1) {
            return { icon: isDay ? 'sun' : 'moon', label: this.t('focus_weather_clear', 'Ясно') };
        }
        if (c === 2 || c === 3) {
            return { icon: 'cloud', label: this.t('focus_weather_cloudy', 'Облачно') };
        }
        if (c === 45 || c === 48) {
            return { icon: 'cloud-fog', label: this.t('focus_weather_fog', 'Туман') };
        }
        if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) {
            return { icon: 'cloud-rain', label: this.t('focus_weather_rain', 'Дождь') };
        }
        if ((c >= 71 && c <= 77) || c === 85 || c === 86) {
            return { icon: 'snowflake', label: this.t('focus_weather_snow', 'Снег') };
        }
        if (c >= 95) {
            return { icon: 'cloud-lightning', label: this.t('focus_weather_storm', 'Гроза') };
        }
        return { icon: 'cloud', label: this.t('focus_weather_cloudy', 'Облачно') };
    },

    _rotLabel() {
        switch (this._rotationMode) {
            case 'portrait': return this.t('focus_rot_portrait', '0°');
            case 'cw90': return this.t('focus_rot_right', '+90°');
            case 'ccw90': return this.t('focus_rot_left', '-90°');
            default: return this.t('focus_rot_auto', 'Авто');
        }
    },

    _formatClock(date = new Date()) {
        const hh = String(date.getHours()).padStart(2, '0');
        const mm = String(date.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
    },

    _formatDate(date = new Date()) {
        const locMap = { ru: 'ru-RU', kk: 'kk-KZ', en: 'en-US' };
        const loc = locMap[String(state.lang || 'ru').split('-')[0]] || 'ru-RU';
        try {
            return new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'long' }).format(date);
        } catch (_) {
            return date.toDateString();
        }
    },

    _breaksSummary(minutes) {
        if (minutes <= 20) return this.t('focus_no_breaks', 'Без перерывов');
        if (minutes >= 60) return this.t('focus_two_breaks', '2 перерыва по 5 мин');
        return this.t('focus_one_break', '1 перерыв · 5 мин');
    },

    _esc(val) {
        return String(val ?? '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    },

    _mount() {
        const existing = document.getElementById('focus-mode-root');
        if (existing) existing.remove();

        const root = document.createElement('div');
        root.id = 'focus-mode-root';
        root.dataset.orient = 'portrait';
        root.dataset.layout = 'portrait';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.innerHTML = `
            <div class="fm-canvas">
                <div class="fm-stage">
                    <header class="fm-hud">
                        <div class="fm-hud-group">
                            <button type="button" class="fm-hud-btn" data-fm-action="rotate" id="fm-btn-rotate">
                                <i data-lucide="rotate-cw"></i>
                                <span id="fm-rot-label">${this._esc(this._rotLabel())}</span>
                            </button>
                            <button type="button" class="fm-hud-btn is-icon" data-fm-action="mute" id="fm-btn-mute" aria-label="${this._esc(this.t('focus_sound_on', 'Звук'))}">
                                <i data-lucide="volume-2"></i>
                            </button>
                        </div>
                        <button type="button" class="fm-hud-btn is-icon" data-fm-action="exit" aria-label="${this._esc(this.t('focus_exit', 'Выход'))}">
                            <i data-lucide="x"></i>
                        </button>
                    </header>
                    <main class="fm-main">
                        <section class="fm-info-pane" id="fm-info-pane"></section>
                        <div class="fm-divider"></div>
                        <section class="fm-focus-pane" id="fm-focus-pane"></section>
                    </main>
                </div>
            </div>
            <div class="fm-flash" aria-hidden="true"></div>
        `;

        root.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-fm-action]');
            if (!btn) return;
            const action = btn.dataset.fmAction;
            if (action === 'exit') this.exit();
            else if (action === 'rotate') this.cycleRotationMode();
            else if (action === 'mute') this.toggleMute();
            else if (action === 'dec') this.adjustDuration(-5);
            else if (action === 'inc') this.adjustDuration(5);
            else if (action === 'start') this.startTimer();
            else if (action === 'pause') this.togglePause();
            else if (action === 'skip') this.skipBreak();
            else if (action === 'reset') this.resetTimer();
        });

        root.addEventListener('input', (e) => {
            if (e.target && e.target.id === 'fm-duration-slider') {
                this.setDuration(e.target.value);
            }
        });

        document.body.appendChild(root);
        document.body.classList.add('aru-focus-mode');
        this._root = root;
    },

    _render() {
        if (!this._root) return;
        const rotLabel = this._root.querySelector('#fm-rot-label');
        if (rotLabel) rotLabel.textContent = this._rotLabel();

        const muteBtn = this._root.querySelector('#fm-btn-mute');
        if (muteBtn) {
            muteBtn.setAttribute('aria-label', this._muted ? this.t('focus_sound_off', 'Без звука') : this.t('focus_sound_on', 'Звук'));
            muteBtn.innerHTML = `<i data-lucide="${this._muted ? 'volume-x' : 'volume-2'}"></i>`;
        }

        this._renderClockAndWeather();
        this._renderFocusPane();
        window.lucide?.createIcons?.();
    },

    _renderClockAndWeather() {
        const pane = this._root?.querySelector('#fm-info-pane');
        if (!pane) return;
        const now = new Date();
        let weatherHtml = '';
        if (this._weather && this._weather.current) {
            const meta = this._weatherMeta(this._weather.current.code, this._weather.current.isDay);
            const temp = `${this._weather.current.temp > 0 ? '+' : ''}${this._weather.current.temp}°`;
            weatherHtml = `
                <div class="fm-weather">
                    <i data-lucide="${meta.icon}"></i>
                    <span class="fm-weather-temp">${this._esc(temp)}</span>
                    <span class="fm-weather-sep">·</span>
                    <span>${this._esc(meta.label)}</span>
                </div>`;
        }

        pane.innerHTML = `
            <div class="fm-clock">${this._esc(this._formatClock(now))}</div>
            <div class="fm-date">${this._esc(this._formatDate(now))}</div>
            ${weatherHtml}
        `;
        window.lucide?.createIcons?.();
    },

    _renderFocusPane() {
        const pane = this._root?.querySelector('#fm-focus-pane');
        if (!pane) return;
        const minShort = this.t('focus_minutes_short', 'мин');

        if (this._phase === 'setup') {
            pane.innerHTML = `
                <div class="fm-focus-label">${this._esc(this.t('focus_title', 'Концентрация'))}</div>
                <div class="fm-duration-big">${this._durationMin} ${this._esc(minShort)}</div>
                <div class="fm-slider-row">
                    <button type="button" class="fm-step-btn" data-fm-action="dec" aria-label="-5">-</button>
                    <input type="range" id="fm-duration-slider" class="fm-range" min="5" max="60" step="5" value="${this._durationMin}" aria-label="${this._esc(this.t('focus_title', 'Концентрация'))}">
                    <button type="button" class="fm-step-btn" data-fm-action="inc" aria-label="+5">+</button>
                </div>
                <div class="fm-subtext">${this._esc(this._breaksSummary(this._durationMin))}</div>
                <div class="fm-actions">
                    <button type="button" class="fm-btn fm-btn-primary" data-fm-action="start">
                        <i data-lucide="play"></i>
                        <span>${this._esc(this.t('focus_start', 'Начать'))}</span>
                    </button>
                </div>
            `;
            window.lucide?.createIcons?.();
            return;
        }

        if (this._phase === 'done') {
            const focusedTotal = this._schedule
                .filter(s => s.type === 'work')
                .reduce((sum, s) => sum + s.minutes, 0);
            pane.innerHTML = `
                <div class="fm-focus-label">${this._esc(this.t('focus_phase_done', 'Сессия завершена'))}</div>
                <div class="fm-duration-big">${focusedTotal} ${this._esc(minShort)}</div>
                <div class="fm-subtext">${this._esc(this.t('focus_done_subtitle', 'Отличная работа'))}</div>
                <div class="fm-actions">
                    <button type="button" class="fm-btn fm-btn-primary" data-fm-action="reset">
                        <i data-lucide="rotate-ccw"></i>
                        <span>${this._esc(this.t('focus_restart', 'Еще раз'))}</span>
                    </button>
                    <button type="button" class="fm-btn" data-fm-action="exit">
                        <span>${this._esc(this.t('focus_exit', 'Выход'))}</span>
                    </button>
                </div>
            `;
            window.lucide?.createIcons?.();
            return;
        }

        // Running or paused
        const curStep = this._schedule[this._stepIndex] || { type: 'work', minutes: this._durationMin };
        const isBreak = curStep.type === 'break';
        const remainingMs = this._phase === 'running'
            ? Math.max(0, this._stepEndMs - Date.now())
            : Math.max(0, this._stepRemainingMs);
        const remainingMin = Math.max(1, Math.ceil(remainingMs / 60000));
        const totalStepMs = Math.max(1, curStep.minutes * 60000);
        const progressPct = Math.max(0, Math.min(100, Math.round(((totalStepMs - remainingMs) / totalStepMs) * 100)));

        const workStepsTotal = this._schedule.filter(s => s.type === 'work').length;
        const workStepCurrent = this._schedule.slice(0, this._stepIndex + 1).filter(s => s.type === 'work').length;
        const labelBase = isBreak ? this.t('focus_phase_break', 'Перерыв') : this.t('focus_phase_work', 'Фокус');
        const labelText = (!isBreak && workStepsTotal > 1) ? `${labelBase} · ${workStepCurrent}/${workStepsTotal}` : labelBase;

        const segmentsHtml = this._schedule.length > 1
            ? `<div class="fm-segments">${this._schedule.map((seg, i) => {
                const cls = i < this._stepIndex ? 'is-done' : (i === this._stepIndex ? 'is-active' : '');
                return `<span class="fm-seg ${seg.type === 'break' ? 'is-break' : ''} ${cls}" style="flex:${seg.minutes}"></span>`;
            }).join('')}</div>`
            : '';

        pane.innerHTML = `
            <div class="fm-focus-label">${this._esc(labelText)}</div>
            <div class="fm-duration-big">${remainingMin} ${this._esc(minShort)}</div>
            ${segmentsHtml}
            <div class="fm-progress-track">
                <div class="fm-progress-fill" style="width: ${progressPct}%"></div>
            </div>
            <div class="fm-actions">
                <button type="button" class="fm-btn fm-btn-primary" data-fm-action="pause">
                    <i data-lucide="${this._phase === 'paused' ? 'play' : 'pause'}"></i>
                    <span>${this._esc(this._phase === 'paused' ? this.t('focus_resume', 'Продолжить') : this.t('focus_pause', 'Пауза'))}</span>
                </button>
                ${isBreak ? `
                <button type="button" class="fm-btn" data-fm-action="skip">
                    <i data-lucide="skip-forward"></i>
                    <span>${this._esc(this.t('focus_skip_break', 'Пропустить перерыв'))}</span>
                </button>` : ''}
                <button type="button" class="fm-btn" data-fm-action="reset">
                    <i data-lucide="square"></i>
                    <span>${this._esc(this.t('focus_reset', 'Сброс'))}</span>
                </button>
            </div>
        `;
        window.lucide?.createIcons?.();
    }
};
