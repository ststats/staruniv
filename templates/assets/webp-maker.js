/**
 * 도구 > 움짤변환기(webp-maker.html): 영상·움짤·사진에 텍스트·테두리를 얹어 GIF(기본)나 WebP로 만든다.
 * 처리는 브라우저 안에서만 한다. 사진(한 장짜리)은 정지 그림으로, 영상·움짤은 움직이는 그림으로 저장한다.
 * GIF는 장면을 한 장씩 gifski(gifski-worker.js, 장면 사이 색을 함께 골라 수천 색)에 넘겨 한 흐름으로 줄이고,
 * gifski를 못 쓰면 gifenc.js로(장면마다 256색, 앞 장면에서 바뀐 곳만 덧그림) 만든다. WebP는 브라우저 인코더로 만든다.
 * 사이트 도구 페이지가 iframe으로 띄우고, 높이·테마는 page-tools.js가 맞춰 준다.
 */

// 사이트와 같은 테마 저장값을 쓰고, 다른 창에서 바꾼 것은 storage 이벤트로 따라간다.
function webpApplyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}
try {
    webpApplyTheme(
        localStorage.getItem('staruniv-theme') ||
            (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    );
} catch (e) {
    webpApplyTheme('light');
}
window.addEventListener('storage', e => {
    if (e.key === 'staruniv-theme' && e.newValue) webpApplyTheme(e.newValue);
});

// head에서 실리므로 DOM이 만들어진 뒤 시작한다
document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const $$ = sel => document.querySelectorAll(sel);
    const show = (el, on) => el.classList.toggle('hidden', !on);
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const round2 = v => Math.round(v * 100) / 100;
    const fireInput = el => el.dispatchEvent(new Event('input', { bubbles: true }));

    const video = $('video');
    const pv = $('preview');
    const pctx = pv.getContext('2d');

    const state = {
        loaded: false,
        converting: false,
        sourceController: null,
        conversionController: null,
        active: true,
        fileName: 'output',
        srcURL: null,
        firstOnly: false, // 움짤을 첫 장만 읽었는지(ImageDecoder가 없는 브라우저)
        resultURLs: [],
        frame: 'none',
        crop: null,
        cropEditing: false,
        sel: { s: 0, e: 0 },
        picking: false, // 투명색을 미리보기에서 찍는 중
    };

    // ---------- 원본 ----------
    // 영상은 <video>에 맡기고, 움짤·사진은 프레임을 미리 풀어 두고 재생 시각을 직접 센다.
    const media = {
        kind: 'video',
        frames: [], // 이미지: { image, end } (end: 그 프레임이 끝나는 시각, 초)
        alpha: false, // 원본에 투명한 곳이 있는지(투명 움짤·사진). 있으면 그 자리는 투명한 채로 저장한다
        frameDur: 0, // 영상 한 프레임 길이(초). 불러온 뒤 잠깐 재생해 잰다(drawThumbs), 모르면 0
        frameDurReady: Promise.resolve(), // frameDur을 다 쟀을 때(콤보는 이걸 기다렸다가 뽑을 시각을 정한다)
        frameDurMeasured: null, // frameDurReady를 끝낸다
        still: false,
        t: 0,
        playing: null, // 이미지 재생 중이면 { t: 재생을 시작한 시각, at: 그때 performance.now() }
        get width() {
            return this.kind === 'video' ? video.videoWidth : this.frames[0].image.width;
        },
        get height() {
            return this.kind === 'video' ? video.videoHeight : this.frames[0].image.height;
        },
        get duration() {
            return this.kind === 'video' ? video.duration : this.frames.at(-1).end;
        },
        get paused() {
            return this.kind === 'video' ? video.paused : !this.playing;
        },
        get currentTime() {
            if (this.kind === 'video') return video.currentTime;
            return this.playing ? this.playing.t + (performance.now() - this.playing.at) / 1000 : this.t;
        },
        set currentTime(t) {
            if (this.kind === 'video') video.currentTime = t;
            else {
                this.t = clamp(t, 0, this.duration);
                if (this.playing) this.playing = { t: this.t, at: performance.now() };
            }
        },
        // 지금 시각의 그림(drawImage에 그대로 넘긴다)
        get image() {
            return this.kind === 'video' ? video : this.frameAt(this.currentTime);
        },
        // 이미지: t초에 보이는 프레임
        frameAt(t) {
            let lo = 0,
                hi = this.frames.length - 1;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (this.frames[mid].end > t) hi = mid;
                else lo = mid + 1;
            }
            return this.frames[lo].image;
        },
        play() {
            if (this.kind === 'video') return void video.play();
            if (this.playing || this.still) return;
            this.playing = { t: this.t, at: performance.now() };
            playUI(true);
            requestDraw();
        },
        pause() {
            if (this.kind === 'video') return video.pause();
            if (!this.playing) return;
            this.t = this.currentTime;
            this.playing = null;
            playUI(false);
        },
        seek(t, signal) {
            if (this.kind === 'video') return seekTo(video, t, signal);
            this.currentTime = t;
            return Promise.resolve();
        },
        release() {
            this.pause();
            this.frames.forEach(f => f.image.close());
            this.frames = [];
            this.still = false;
            this.t = 0;
        },
    };
    const playUI = on => {
        $('play').textContent = on ? '❚❚' : '▶';
    };

    // ---------- 공통 입력 UI ----------
    function segmented(id, onPick) {
        const buttons = $$(`#${id} button`);
        // 색만으로 표시하지 않게 화면 읽기 프로그램에도 알린다
        const set = v =>
            buttons.forEach(b => {
                b.classList.toggle('active', b.dataset.v === v);
                b.setAttribute('aria-pressed', String(b.dataset.v === v));
            });
        buttons.forEach(b => b.setAttribute('aria-pressed', String(b.classList.contains('active'))));
        buttons.forEach(b =>
            b.addEventListener('click', () => {
                onPick(b.dataset.v);
                set(b.dataset.v);
            })
        );
        return set;
    }

    function stepNumber(input, dir, big) {
        const step = +input.step || 1;
        const decimals = (String(input.step).split('.')[1] || '').length;
        let v = (+input.value || 0) + dir * step * (big ? 10 : 1);
        if (input.min !== '') v = Math.max(+input.min, v);
        if (input.max !== '') v = Math.min(+input.max, v);
        input.value = +v.toFixed(decimals);
        fireInput(input);
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    $$('input[type=number]').forEach(input => {
        const wrap = Object.assign(document.createElement('span'), { className: 'stepper' });
        input.replaceWith(wrap);
        const button = (label, dir) => {
            const b = Object.assign(document.createElement('button'), {
                type: 'button',
                textContent: label,
                tabIndex: -1,
                title: 'Shift: ×10',
            });
            let delay, repeat;
            const stop = () => {
                clearTimeout(delay);
                clearInterval(repeat);
            };
            b.addEventListener('pointerdown', e => {
                e.preventDefault();
                stepNumber(input, dir, e.shiftKey);
                delay = setTimeout(() => {
                    repeat = setInterval(() => stepNumber(input, dir, e.shiftKey), 50);
                }, 350);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => b.addEventListener(t, stop));
            return b;
        };
        wrap.append(button('−', -1), input);
        if (input.dataset.unit)
            wrap.append(
                Object.assign(document.createElement('span'), { className: 'unit', textContent: input.dataset.unit })
            );
        wrap.append(button('+', 1));
        // 칸에 포커스가 있을 때만 휠로 조절 (페이지 스크롤 중 실수로 바뀌지 않게)
        input.addEventListener(
            'wheel',
            e => {
                if (document.activeElement !== input) return;
                e.preventDefault();
                stepNumber(input, e.deltaY < 0 ? 1 : -1, e.shiftKey);
            },
            { passive: false }
        );
    });

    const SWATCHES = [
        ['#ffffff', '흰색'],
        ['#000000', '검정'],
        ['#3a3a3a', '진회색'],
        ['#ffe14d', '노랑'],
        ['#ff9f40', '주황'],
        ['#ff4b4b', '빨강'],
        ['#ff8fb1', '분홍'],
        ['#ffd1dc', '연분홍'],
        ['#4cd964', '초록'],
        ['#5ac8fa', '하늘'],
        ['#3478f6', '파랑'],
        ['#a974ff', '보라'],
        ['#8b5a3c', '갈색'],
    ];
    const closePalettes = () => $$('.swatches.is-open').forEach(p => p.classList.remove('is-open'));
    $$('input[type=color]').forEach(input => {
        const pop = Object.assign(document.createElement('div'), { className: 'swatches' });
        for (const [c, name] of SWATCHES) {
            const b = Object.assign(document.createElement('button'), { className: 'dot', title: name });
            b.dataset.c = c;
            b.style.background = c;
            b.addEventListener('click', () => {
                input.value = c;
                fireInput(input);
                closePalettes();
            });
            pop.append(b);
        }
        if (input.showPicker) {
            const custom = Object.assign(document.createElement('button'), {
                className: 'custom text-action',
                textContent: '다른 색 직접 고르기',
            });
            custom.addEventListener('click', () => {
                closePalettes();
                input.showPicker();
            });
            pop.append(custom);
        }
        // 설정 카드 안에 두면 잘린다. body에 두고 색 칸 아래(모자라면 위)에 띄운다.
        document.body.append(pop);
        input.addEventListener('click', e => {
            e.preventDefault();
            const open = !pop.classList.contains('is-open');
            closePalettes();
            if (!open) return;
            pop.classList.add('is-open');
            const r = input.getBoundingClientRect();
            const w = pop.offsetWidth,
                h = pop.offsetHeight;
            pop.style.left = `${clamp(r.left, 8, Math.max(8, innerWidth - w - 8))}px`;
            pop.style.top = `${r.bottom + 6 + h > innerHeight - 8 && r.top - h - 6 > 8 ? r.top - h - 6 : r.bottom + 6}px`;
        });
        input._mark = () =>
            pop.querySelectorAll('.dot').forEach(b => b.classList.toggle('active', b.dataset.c === input.value));
        input.addEventListener('input', input._mark);
        input._mark();
    });
    document.addEventListener('pointerdown', e => {
        if (!e.target.closest('.swatches, input[type=color]')) closePalettes();
    });
    // 화면 기준으로 띄운 팝업이라 스크롤·크기 변경 때는 닫는다
    ['scroll', 'resize'].forEach(t => window.addEventListener(t, closePalettes, { passive: true }));

    segmented('tabs', v => $$('[data-panel]').forEach(p => p.classList.toggle('is-open', p.dataset.panel === v)));

    // 숨긴 <select>를 버튼 묶음으로 고른다. 값과 이벤트는 select 그대로라 나머지 코드는 select만 본다.
    const boundMarks = [];
    $$('[data-for]').forEach(group => {
        const sel = $(group.dataset.for);
        const buttons = [...group.querySelectorAll('button[data-v]')];
        const mark = () =>
            buttons.forEach(b => {
                const on = b.dataset.v === sel.value;
                b.classList.toggle('active', on);
                b.setAttribute('aria-pressed', String(on));
            });
        buttons.forEach(b =>
            b.addEventListener('click', () => {
                if (sel.value === b.dataset.v) return;
                sel.value = b.dataset.v;
                fireInput(sel);
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            })
        );
        ['input', 'change'].forEach(t => sel.addEventListener(t, mark));
        boundMarks.push(mark);
        mark();
    });
    const syncBound = () => boundMarks.forEach(mark => mark());

    // ---------- 파일 불러오기 ----------
    $('drop').addEventListener('click', () => $('file').click());
    $('newFile').addEventListener('click', () => $('file').click());
    $('file').addEventListener('change', e => {
        if (e.target.files[0]) loadFile(e.target.files[0]);
        e.target.value = '';
    });
    ['dragenter', 'dragover'].forEach(t =>
        document.addEventListener(t, e => {
            e.preventDefault();
            $('drop').classList.add('over');
        })
    );
    ['dragleave', 'drop'].forEach(t =>
        document.addEventListener(t, e => {
            e.preventDefault();
            $('drop').classList.remove('over');
        })
    );
    document.addEventListener('drop', e => {
        const f = [...(e.dataTransfer?.files || [])].find(
            f => f.type.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v|ogv)$/i.test(f.name) || isImageFile(f)
        );
        if (f) loadFile(f);
    });

    const IMAGE_TYPES = {
        gif: 'image/gif',
        webp: 'image/webp',
        png: 'image/png',
        apng: 'image/apng',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        avif: 'image/avif',
        bmp: 'image/bmp',
    };
    const imageType = f => f.type || IMAGE_TYPES[(f.name.match(/\.(\w+)$/)?.[1] || '').toLowerCase()] || '';
    const isImageFile = f => imageType(f).startsWith('image/');

    function loadFile(file) {
        state.sourceController?.abort(new DOMException('파일이 바뀌었어요', 'AbortError'));
        cancelConversion();
        state.sourceController = new AbortController();
        media.pause();
        media.release();
        showError('');
        state.loaded = false;
        document.body.classList.remove('is-loaded');
        stopPreview();
        clearResult();
        show($('result'), false);
        if (state.srcURL) URL.revokeObjectURL(state.srcURL);
        state.srcURL = null;
        state.fileName = file.name.replace(/\.[^.]+$/, '') || 'output';
        if (isImageFile(file)) {
            media.kind = 'image';
            video.removeAttribute('src');
            video.load();
            loadImage(file, state.sourceController.signal);
        } else {
            media.kind = 'video';
            media.alpha = false;
            media.frameDur = 0;
            let measured;
            media.frameDurReady = new Promise(resolve => (measured = resolve));
            media.frameDurMeasured = measured;
            state.srcURL = URL.createObjectURL(file);
            video.src = state.srcURL;
        }
    }

    // 큰 움짤을 통째로 풀면 메모리가 모자라므로 프레임 전체 픽셀에 상한을 둔다(RGBA 기준 약 1GB)
    const MAX_FRAME_BYTES = 1024 ** 3;

    // 투명한 곳이 있는 그림인지: 작게 줄여 알파만 훑는다(움짤은 장마다 보므로 가볍게)
    const alphaProbe = new OffscreenCanvas(128, 128).getContext('2d', { willReadFrequently: true });
    function hasTransparency(image) {
        alphaProbe.clearRect(0, 0, 128, 128);
        alphaProbe.drawImage(image, 0, 0, 128, 128);
        const d = alphaProbe.getImageData(0, 0, 128, 128).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
        return false;
    }
    // 움직이는 이미지는 ImageDecoder(WebCodecs)로 프레임을 모두 푼다. 한 장짜리이거나 ImageDecoder가 없으면
    // createImageBitmap으로 첫 장만 쓴다(사진의 EXIF 회전도 이쪽이 맞춰 준다).
    async function decodeImage(file, signal) {
        const type = imageType(file);
        const first = async () => [{ image: await createImageBitmap(file), end: 0 }];
        const canAnimate = /gif|webp|png|avif/.test(type);
        if (!canAnimate) return { frames: await first() };
        if (!('ImageDecoder' in window) || !(await ImageDecoder.isTypeSupported(type).catch(() => false)))
            return { frames: await first(), firstOnly: true };
        const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type });
        const frames = [];
        try {
            await decoder.tracks.ready;
            await decoder.completed;
            const track = decoder.tracks.selectedTrack;
            if (!track?.animated || track.frameCount < 2) return { frames: await first() };
            let end = 0;
            for (let i = 0; i < track.frameCount; i++) {
                signal.throwIfAborted();
                const { image } = await decoder.decode({ frameIndex: i });
                try {
                    if (i === 0 && track.frameCount * image.displayWidth * image.displayHeight * 4 > MAX_FRAME_BYTES)
                        throw new Error(
                            `움짤이 너무 커서 불러올 수 없어요(${image.displayWidth}×${image.displayHeight} · ${track.frameCount}프레임). 크기나 프레임 수를 줄여 주세요`
                        );
                    // 브라우저처럼 지연이 10ms 이하인 프레임은 100ms로 본다(GIF에 흔하다)
                    const ms = (image.duration ?? 0) / 1000;
                    end += (ms > 10 ? ms : 100) / 1000;
                    frames.push({ image: await createImageBitmap(image), end });
                } finally {
                    image.close();
                }
            }
            return { frames };
        } catch (error) {
            frames.forEach(f => f.image.close());
            throw error;
        } finally {
            decoder.close();
        }
    }

    async function loadImage(file, signal) {
        try {
            const { frames, firstOnly } = await decodeImage(file, signal);
            if (signal.aborted) return frames.forEach(f => f.image.close());
            media.frames = frames;
            media.still = frames.length === 1;
            media.alpha = file.type !== 'image/jpeg' && frames.some(f => hasTransparency(f.image));
            state.firstOnly = !!firstOnly;
            sourceReady();
        } catch (error) {
            if (!signal.aborted)
                showError(
                    error.name === 'EncodingError' || error.name === 'InvalidStateError'
                        ? '이미지를 불러올 수 없어요. 브라우저가 지원하는 형식(GIF, WebP, PNG, JPG 등)인지 확인해주세요'
                        : error.message || String(error)
                );
        }
    }

    // 영상·이미지 공통: 길이·크기를 알게 된 뒤 편집 화면을 연다
    function sourceReady() {
        const d = media.duration;
        document.body.classList.toggle('is-still', media.still);
        document.body.classList.toggle('is-anim-image', media.kind === 'image' && !media.still);
        $('start').value = 0;
        $('end').value = round2(d);
        $('srcBadge').textContent = `원본 ${media.width}×${media.height}`;
        $('origSize').textContent = `${media.width}×${media.height}`;
        show($('srcBadge'), true);
        show($('drop'), false);
        show($('editor'), true);
        document.body.classList.add('is-loaded');
        $('convert').disabled = false;
        state.loaded = true;
        state.crop = null;
        state.cropEditing = false;
        media.currentTime = 0;
        playUI(false);
        cropUI();
        requestDraw();
        renderLayerTabs();
        if (!media.still) drawThumbs(state.sourceController.signal);
    }

    video.addEventListener('loadedmetadata', async () => {
        const signal = state.sourceController?.signal;
        try {
            // 일부 WebM은 duration이 Infinity → 끝으로 탐색해야 실제 길이가 잡힘
            if (!isFinite(video.duration)) {
                await waitForMedia(
                    video,
                    ['durationchange'],
                    () => {
                        video.currentTime = 1e9;
                    },
                    signal,
                    () => Number.isFinite(video.duration)
                );
            }
            signal?.throwIfAborted();
            state.firstOnly = false;
            sourceReady();
        } catch (error) {
            if (!signal?.aborted) showError(error.message || String(error));
        }
    });
    video.addEventListener(
        'error',
        () =>
            // 이미지로 바꾸며 src를 비울 때도 error가 날 수 있어 영상일 때만 알린다
            media.kind === 'video' &&
            showError('영상을 불러올 수 없어요. 브라우저가 지원하는 형식(MP4/H.264, WebM 등)인지 확인해주세요')
    );

    $('play').addEventListener('click', () => {
        if (!media.paused) return media.pause();
        const s = +$('start').value,
            e = +$('end').value;
        if (media.currentTime < s || media.currentTime >= e) media.currentTime = s;
        media.play();
    });
    // 변환 중 재생(captureByPlaying)은 재생 버튼에 보이지 않는다
    video.addEventListener('play', () => !state.converting && playUI(true));
    video.addEventListener('pause', () => playUI(false));

    // ---------- 구간: 장면 띠 위 손잡이로 시작·끝을 끈다 ----------
    function trimUI() {
        const d = media.duration || 1;
        const st = clamp(+$('start').value, 0, d),
            en = clamp(+$('end').value, 0, d);
        const s = (st / d) * 100,
            e = (en / d) * 100;
        $('dimL').style.width = `${s}%`;
        $('dimR').style.width = `${100 - e}%`;
        $('trimSel').style.left = `${s}%`;
        $('trimSel').style.width = `${Math.max(0, e - s)}%`;
        $('trimStart').style.left = `${s}%`;
        $('trimEnd').style.left = `${e}%`;
        $('rangeLabel').textContent =
            `구간 ${st.toFixed(1)} – ${en.toFixed(1)}초 · ${Math.max(0, en - st).toFixed(1)}초`;
        renderLayerRows();
    }
    // 띠의 빈 곳을 누르거나 끌면 그 장면으로 간다
    const strip = $('strip');
    const scrub = e => {
        const r = strip.getBoundingClientRect();
        media.currentTime = clamp((e.clientX - r.left) / r.width, 0, 1) * media.duration;
        requestDraw();
    };
    strip.addEventListener('pointerdown', e => {
        if (!state.loaded || state.converting || e.target.closest('.trim-h')) return;
        media.pause();
        strip.setPointerCapture(e.pointerId);
        scrub(e);
        strip.addEventListener('pointermove', scrub);
    });
    ['pointerup', 'pointercancel'].forEach(t =>
        strip.addEventListener(t, () => strip.removeEventListener('pointermove', scrub))
    );

    // 장면 띠: 구간 전체에서 고르게 10장을 뽑아 그린다. 영상은 미리보기를 건드리지 않게 따로 연 <video>로 찾는다.
    const THUMBS = 10;
    async function drawThumbs(signal) {
        const c = $('thumbs');
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.round((c.clientWidth || 600) * dpr);
        c.height = Math.round((c.clientHeight || 56) * dpr);
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, c.width, c.height);
        const cw = c.width / THUMBS;
        const cell = (img, iw, ih, i) => {
            const s = Math.max(cw / iw, c.height / ih);
            const sw = cw / s,
                sh = c.height / s;
            ctx.drawImage(
                img,
                (iw - sw) / 2,
                (ih - sh) / 2,
                sw,
                sh,
                Math.round(i * cw),
                0,
                Math.ceil(cw) - 1,
                c.height
            );
        };
        const times = Array.from({ length: THUMBS }, (_, i) => ((i + 0.5) / THUMBS) * media.duration);
        if (media.kind === 'image') {
            times.forEach((t, i) => {
                const img = media.frameAt(t);
                cell(img, img.width, img.height, i);
            });
            return;
        }
        const measured = media.frameDurMeasured; // 이 영상의 것(그새 다른 파일을 열면 바뀐다)
        const v = Object.assign(document.createElement('video'), {
            muted: true,
            playsInline: true,
            preload: 'auto',
            src: state.srcURL,
        });
        try {
            await waitForMedia(
                v,
                ['loadeddata'],
                () => {},
                signal,
                () => v.readyState >= 2
            );
            if (!media.frameDur) {
                const d = await measureFrameDur(v, signal);
                signal.throwIfAborted();
                media.frameDur = d;
                if (d) updateInfo();
            }
            measured?.();
            for (let i = 0; i < THUMBS; i++) {
                await seekTo(v, times[i], signal);
                cell(v, v.videoWidth, v.videoHeight, i);
            }
        } catch {
            // 장면 띠는 꾸밈이라 실패해도 편집은 그대로 된다
        } finally {
            measured?.();
            v.removeAttribute('src');
            v.load();
        }
    }

    [
        ['trimStart', 'start'],
        ['trimEnd', 'end'],
    ].forEach(([handle, field]) => {
        const el = $(handle);
        // 시작과 끝이 겹치지 않게 0.1초는 띄운다
        const set = t => {
            const d = media.duration;
            t = field === 'start' ? Math.min(t, +$('end').value - 0.1) : Math.max(t, +$('start').value + 0.1);
            $(field).value = round2(clamp(t, 0, d));
            media.currentTime = +$(field).value;
            fireInput($(field));
        };
        const move = e => {
            const r = el.parentElement.getBoundingClientRect();
            set(((e.clientX - r.left) / r.width) * media.duration);
        };
        el.addEventListener('pointerdown', e => {
            if (!state.loaded || state.converting) return;
            e.preventDefault();
            media.pause();
            el.setPointerCapture(e.pointerId);
            el.addEventListener('pointermove', move);
        });
        ['pointerup', 'pointercancel'].forEach(t =>
            el.addEventListener(t, () => el.removeEventListener('pointermove', move))
        );
        // 키보드: 좌우 화살표로 0.1초씩
        el.addEventListener('keydown', e => {
            const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (!dir || !state.loaded) return;
            e.preventDefault();
            set(+$(field).value + dir * 0.1);
        });
    });

    // ---------- 출력 설정 ----------
    function outSize() {
        const mode = $('sizeMode').value;
        let w, h;
        if (mode === 'orig') {
            const c = state.crop || { w: media.width, h: media.height };
            w = c.w;
            h = c.h;
        } else if (mode === 'custom') {
            w = +$('cw').value || 200;
            h = +$('ch').value || 200;
        } else if (comboParts() > 1) {
            w = COMBO_PIECE * comboParts();
            h = COMBO_PIECE;
        } else {
            w = h = +mode;
        }
        const fix = v => clamp(Math.round(v), 1, 16383);
        return { w: fix(w), h: fix(h) };
    }
    // 콤보콘: 가로로 긴 그림(400×200, 600×200)을 200×200 조각 2·3개로 나눠 따로 저장한다(나란히 붙이면 한 그림)
    const COMBO_PIECE = 200;
    const comboParts = () => ({ combo2: 2, combo3: 3 })[$('sizeMode').value] || 1;
    // 자르기 비율: 정해진 비율(1:1, 2:1, 3:1, 16:9), 자유, 직접(가로:세로를 숫자로, 비우면 자유와 같다)
    function cropRatio() {
        const v = $('cropRatio').value;
        if (v === 'free') return null;
        if (v !== 'custom') return +v;
        const a = +$('cropRA').value,
            b = +$('cropRB').value;
        return a > 0 && b > 0 ? a / b : null;
    }
    // 출력 크기를 바꾸면 그 모양에 맞는 비율을 골라 둔다(200×200 → 1:1, 콤보 2칸 → 2:1 …). 맞는 게 없으면 직접에
    // 출력 크기의 비율을 넣고, 원본 크기면 자유로 둔다
    function matchCropRatio() {
        const before = [$('cropRatio').value, $('cropRA').value, $('cropRB').value].join();
        let v = 'free',
            a = $('cropRA').value,
            b = $('cropRB').value;
        if ($('sizeMode').value !== 'orig') {
            v = 'custom';
            const { w, h } = outSize();
            const hit = [...$('cropRatio').options].find(o => +o.value > 0 && Math.abs(+o.value - w / h) < 0.01);
            if (hit) v = hit.value;
            else {
                const gcd = (x, y) => (y ? gcd(y, x % y) : x);
                const g = gcd(w, h);
                [a, b] = [w / g, h / g];
            }
        }
        $('cropRatio').value = v;
        $('cropRA').value = a;
        $('cropRB').value = b;
        syncBound();
        if ([v, $('cropRA').value, $('cropRB').value].join() !== before)
            $('cropRatio').dispatchEvent(new Event('change'));
    }
    ['cropRA', 'cropRB'].forEach(id =>
        $(id).addEventListener('input', () => $('cropRatio').dispatchEvent(new Event('change')))
    );

    function keepAspect(changed) {
        if ($('lockAR').checked && state.loaded) {
            const c = state.crop || { w: media.width, h: media.height };
            if (changed === 'cw') $('ch').value = Math.round((+$('cw').value * c.h) / c.w);
            else $('cw').value = Math.round((+$('ch').value * c.w) / c.h);
        } else matchCropRatio();
        updateInfo();
    }
    ['cw', 'ch'].forEach(id => $(id).addEventListener('input', () => keepAspect(id)));
    $('lockAR').addEventListener('change', () => keepAspect('cw'));
    $('sizeMode').addEventListener('change', () => {
        const m = $('sizeMode').value;
        show($('customSize'), m === 'custom');
        show($('fitRow'), m !== 'orig');
        matchCropRatio();
        cropUI();
    });
    ['start', 'end', 'fps', 'quality'].forEach(id => $(id).addEventListener('input', updateInfo));
    ['fps', 'lossless', 'format'].forEach(id => $(id).addEventListener('change', updateInfo));

    // 움짤은 fps 대신 원본 프레임 간격을 그대로 쓴다(framePlan)
    const rateLabel = () => {
        if (media.kind === 'image') return '원본 간격';
        const step = comboStep(+$('fps').value);
        return step ? `${+(1000 / step.show).toFixed(1)}fps(${step.show / 1000}초 간격)` : `${$('fps').value}fps`;
    };
    // 콤보콘 조각은 나란히 맞물려야 해서 장면 간격을 하나로 맞춘다. GIF는 간격을 0.01초 단위로만 적어서 30fps
    // (0.0333초)면 0.03·0.03·0.04초가 섞이므로, 0.01초 단위 간격 하나(show, ms)로 보여 준다.
    // 뽑는 간격(every, 초)은 원본 프레임 k장마다로 맞춘다: 보여 주는 간격으로 뽑으면 원본 프레임 사이를 미끄러져
    // 몇 장마다 같은 장면이 겹치거나 건너뛰어 움직임이 끊긴다(30fps 영상을 0.03초마다 뽑으면 10장에 한 번 겹침).
    // 그래서 재생 속도가 원본과 조금 다를 수 있다(30fps → 0.03초면 1.1배). 프레임 길이를 모르면 보여 주는 간격으로 뽑는다.
    // WebP는 1ms 단위. 움짤은 원본 간격 그대로 둔다(다시 뽑으면 장면이 겹치거나 빠져 끊겨 보이고, 조각들은 이미
    // 같은 간격 목록을 가져 맞물린다). 콤보가 아니거나 움짤이면 null
    function comboStep(fps) {
        if (comboParts() === 1 || media.kind !== 'video') return null;
        const fd = media.frameDur;
        const every = fd ? Math.max(1, Math.round(1 / (fps * fd))) * fd : 1 / fps;
        const show = isGif() ? 10 * Math.max(2, Math.round(every * 100)) : Math.max(1, Math.round(every * 1000));
        return { show, every: fd ? every : show / 1000, fd };
    }

    const isGif = () => $('format').value === 'gif';
    const formatName = () => (isGif() ? 'GIF' : 'WebP');
    const qualityLabel = () => (!isGif() && $('lossless').checked ? '무손실' : `품질 ${$('quality').value}`);

    function updateInfo() {
        const gif = isGif();
        const lossless = $('lossless').checked;
        show($('qualityRow'), gif || !lossless);
        // GIF는 100까지(조금 더 곱고 덜 일렁인다). WebP는 품질 100이 무손실이라 99까지만 두고 무손실은 따로 고른다
        const qMax = gif ? 100 : 99;
        $('quality').max = qMax;
        if (+$('quality').value > qMax) $('quality').value = qMax;
        show($('losslessRow'), !gif);
        $('convertLabel').textContent = `${formatName()} 만들기`;
        $('formatHint').textContent = gif
            ? '어디서나 열리지만 WebP보다 파일이 크고 색이 거칠 수 있어요. 반투명한 곳은 투명·불투명 중 하나가 돼요'
            : '화질이 좋고 파일이 작아요. 일부 사이트·앱에서는 안 열릴 수 있어요';
        $('qualityHint').textContent = gif
            ? '낮출수록 파일이 작아지지만 어두운 배경에 얼룩이 생기고 움직이는 곳이 번져요. 90 이상 추천, 100이 가장 고와요'
            : lossless
              ? '원본 픽셀 그대로 저장해요. 화질은 최고지만 파일이 몇 배 커질 수 있어요'
              : '손실 압축: 색 경계(특히 빨강·분홍 외곽선)가 살짝 번질 수 있어요. 85 이상 추천';
        if (!state.loaded) return;
        const { w, h } = outSize();
        $('sizeInfo').textContent = `출력: ${w} × ${h} px`;
        trimUI();
        if (media.still) {
            $('sumMain').textContent = '사진 한 장';
            $('sumSub').textContent = `${w}×${h} · ${qualityLabel()}`;
            $('frameInfo').innerHTML =
                `사진 한 장이라 움직이지 않는 ${formatName()}로 저장해요` +
                (state.firstOnly
                    ? ' <span class="warn">— 이 브라우저는 움짤의 첫 장면만 읽어요. 움직임까지 쓰려면 크롬이나 엣지를 써 주세요</span>'
                    : '');
            return;
        }
        const dur = +$('end').value - +$('start').value;
        const n = dur > 0 ? framePlan(+$('start').value, +$('end').value, +$('fps').value).length : 0;
        $('sumMain').textContent = dur > 0 ? `${dur.toFixed(1)}초 · 약 ${n}프레임` : '구간을 골라 주세요';
        $('sumSub').textContent = `${w}×${h} · ${qualityLabel()} · ${rateLabel()}`;
        $('frameInfo').innerHTML =
            dur <= 0
                ? '<span class="err">끝 시간이 시작 시간보다 커야 해요</span>'
                : `길이 ${dur.toFixed(2)}초 · 약 ${n}프레임` +
                  (n > 300
                      ? ' <span class="warn">— 프레임이 많아 변환이 오래 걸리고 파일이 커질 수 있어요</span>'
                      : '') +
                  (gif && media.kind === 'video' && +$('fps').value > GIF_MAX_FPS
                      ? ` <span class="warn">— GIF는 초당 ${GIF_MAX_FPS}장까지만 보여서 몇 장씩 건너뛰어요</span>`
                      : '');
    }

    // ---------- 텍스트 레이어 ----------
    const FIELDS = [
        'text',
        'font',
        'weight',
        'fsize',
        'color',
        'strokeColor',
        'strokeW',
        'outerColor',
        'outerW',
        'margin',
        'tFrom',
        'tTo',
    ];
    const readField = f => {
        const el = $(f);
        return el.type === 'number' ? +el.value : el.value;
    };
    const LAYER_DEFAULTS = {
        ...Object.fromEntries(FIELDS.map(f => [f, readField(f)])),
        outline: 'single',
        anchor: 'bottom',
        x: 0.5,
        y: 0.88,
        timeOn: false,
    };
    // colors: 글자별 색 (null이면 기본 글자색)
    const newLayer = (base = {}) => ({
        ...LAYER_DEFAULTS,
        ...base,
        colors: [...(base.colors || [])],
        _box: null,
        _visible: false,
    });

    const layers = [newLayer()];
    let cur = 0;
    const layer = () => layers[cur];

    // 글자가 추가·삭제돼도 각 글자의 색이 따라가게 함. 새로 친 글자는 바로 앞 글자 색을 이어받음
    function remapColors(oldT, newT, cols) {
        cols = Array.from({ length: oldT.length }, (_, i) => cols[i] ?? null);
        let p = 0;
        while (p < oldT.length && p < newT.length && oldT[p] === newT[p]) p++;
        let q = 0;
        while (q < oldT.length - p && q < newT.length - p && oldT[oldT.length - 1 - q] === newT[newT.length - 1 - q])
            q++;
        const inherit = p > 0 && newT[p] !== '\n' ? cols[p - 1] : null;
        return [...cols.slice(0, p), ...Array(newT.length - p - q).fill(inherit), ...cols.slice(oldT.length - q)];
    }

    function saveLayer() {
        const L = layer();
        if ($('text').value !== L.text) L.colors = remapColors(L.text, $('text').value, L.colors);
        for (const f of FIELDS) L[f] = readField(f);
        L.timeOn = $('timeOn').checked;
        // 다시 만들지 않고 내용만 고친다. 입력 칸이 blur될 때(change) 다시 만들면 막 누른 버튼의 클릭이 사라진다.
        updateLayerCards();
        renderLayerRows();
        timeUI();
    }
    function loadLayer() {
        const L = layer();
        for (const f of FIELDS) $(f).value = L[f];
        $('timeOn').checked = L.timeOn;
        show($('timeGroup'), L.timeOn);
        outlineUI();
        setAnchor(L.anchor);
        $$('input[type=color]').forEach(i => i._mark());
        syncBound();
        renderFonts();
        updateSel();
        renderLayerTabs();
        ensureFont();
    }
    const layerName = (L, i) => L.text.trim().split('\n')[0].slice(0, 12) || `텍스트 ${i + 1}`;
    const layerTime = L => (L.timeOn ? `${round2(L.tFrom)} – ${round2(L.tTo)}초` : '항상 보임');
    const svgIcon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    // 각 텍스트의 글꼴·색·외곽선을 '가' 한 글자로 보여 준다
    function glyphStyle(el, L) {
        el.style.fontFamily = L.font;
        el.style.fontWeight = L.weight;
        el.style.color = L.color;
        el.style.webkitTextStroke = L.outline === 'none' ? '' : `${Math.min(4, L.strokeW)}px ${L.strokeColor}`;
    }
    function renderLayerTabs() {
        const box = $('layerTabs');
        box.replaceChildren();
        layers.forEach((L, i) => {
            const b = Object.assign(document.createElement('button'), {
                type: 'button',
                className: 'layer-card' + (i === cur ? ' active' : ''),
            });
            const glyph = Object.assign(document.createElement('span'), { className: 'glyph', textContent: '가' });
            const meta = Object.assign(document.createElement('span'), { className: 'meta' });
            meta.append(document.createElement('b'), document.createElement('small'));
            b.append(glyph, meta);
            b.addEventListener('click', () => {
                cur = i;
                loadLayer();
            });
            box.append(b);
        });
        const iconButton = (label, d, onClick) => {
            const b = Object.assign(document.createElement('button'), { type: 'button', className: 'icon-btn' });
            b.setAttribute('aria-label', label);
            b.title = label;
            b.innerHTML = svgIcon(d);
            b.addEventListener('click', onClick);
            box.append(b);
        };
        iconButton('텍스트 추가', 'M12 5v14M5 12h14', () => {
            layers.push(newLayer({ ...layer(), text: '', colors: [], anchor: 'middle', timeOn: false }));
            cur = layers.length - 1;
            loadLayer();
            $('text').focus();
        });
        if (layers.length > 1)
            iconButton('이 텍스트 삭제', 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', () => {
                layers.splice(cur, 1);
                cur = Math.max(0, cur - 1);
                loadLayer();
            });
        updateLayerCards();
        renderLayerRows();
        timeUI();
    }
    function updateLayerCards() {
        $$('#layerTabs .layer-card').forEach((b, i) => {
            const L = layers[i];
            if (!L) return;
            b.classList.toggle('active', i === cur);
            b.setAttribute('aria-pressed', String(i === cur));
            glyphStyle(b.querySelector('.glyph'), L);
            b.querySelector('b').textContent = layerName(L, i);
            b.querySelector('small').textContent = media.still ? '' : layerTime(L);
        });
    }
    // 구간 카드 아래: 텍스트마다 보이는 시간을 장면 띠와 같은 시간축의 막대로
    function renderLayerRows() {
        const box = $('layerRows');
        if (!state.loaded || media.still) return box.replaceChildren();
        // 텍스트 수가 바뀔 때만 줄을 새로 만들고, 나머지는 내용만 고친다
        if (box.children.length !== layers.length)
            box.replaceChildren(
                ...layers.map((_, i) => {
                    const row = Object.assign(document.createElement('button'), {
                        type: 'button',
                        className: 'layer-row',
                    });
                    row.append(Object.assign(document.createElement('span'), { className: 'bar' }));
                    row.addEventListener('click', () => {
                        cur = i;
                        loadLayer();
                        $$('#tabs button[data-v=text]').forEach(b => b.click());
                    });
                    return row;
                })
            );
        const d = media.duration || 1;
        [...box.children].forEach((row, i) => {
            const L = layers[i];
            const bar = row.querySelector('.bar');
            row.classList.toggle('active', i === cur);
            bar.className = 'bar' + (L.timeOn ? '' : ' always');
            bar.textContent = L.timeOn ? layerName(L, i) : `${layerName(L, i)} · 항상 보임`;
            const s = L.timeOn ? clamp(L.tFrom / d, 0, 1) : 0,
                e = L.timeOn ? clamp(L.tTo / d, 0, 1) : 1;
            bar.style.left = L.timeOn ? `${s * 100}%` : '';
            bar.style.width = L.timeOn ? `${Math.max(0, e - s) * 100}%` : '';
        });
    }
    // '보일 시간' 카드: 숨긴 체크박스(#timeOn)를 켜고 끈다
    function timeUI() {
        const on = $('timeOn').checked;
        $('timeToggle').setAttribute('aria-pressed', String(on));
        $('timeSummary').textContent = on ? `${round2(+$('tFrom').value)} – ${round2(+$('tTo').value)}초` : '항상 보임';
    }
    $('timeToggle').addEventListener('click', () => {
        $('timeOn').checked = !$('timeOn').checked;
        $('timeOn').dispatchEvent(new Event('change', { bubbles: true }));
    });
    ['input', 'change'].forEach(t =>
        $('textCard').addEventListener(t, e => {
            if (e.target.closest('#layerTabs')) return;
            saveLayer();
            if (['text', 'font', 'weight'].includes(e.target.id)) ensureFont();
        })
    );

    // ---------- 글꼴 고르기 ----------
    // 최근 쓴 글꼴 몇 개는 바로 보이고, 전체는 펼쳐서 글꼴 모양 그대로 고른다(펼치면 최근 줄은 겹치니 숨긴다)
    const fontOptions = [...$('font').options];
    const RECENT_KEY = 'webp-recent-fonts';
    let recentFonts = [];
    try {
        recentFonts = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter(v =>
            fontOptions.some(o => o.value === v)
        );
    } catch {}
    const fontButton = o => {
        const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.textContent });
        b.style.fontFamily = o.value;
        b.dataset.v = o.value;
        b.addEventListener('click', () => pickFont(o.value));
        return b;
    };
    function pickFont(v) {
        recentFonts = [v, ...recentFonts.filter(f => f !== v)].slice(0, 8);
        try {
            localStorage.setItem(RECENT_KEY, JSON.stringify(recentFonts));
        } catch {}
        if ($('font').value !== v) {
            $('font').value = v;
            fireInput($('font'));
        }
        renderFonts();
    }
    function renderFonts() {
        const v = $('font').value;
        const order = [v, ...recentFonts, ...fontOptions.map(o => o.value)];
        const chips = [...new Set(order)].slice(0, 5).map(f => fontOptions.find(o => o.value === f));
        $('fontChips').replaceChildren(...chips.map(fontButton));
        $$('#fontChips button, #fontGrid button').forEach(b => {
            b.classList.toggle('active', b.dataset.v === v);
            b.setAttribute('aria-pressed', String(b.dataset.v === v));
        });
    }
    $('fontGrid').append(
        ...[...$('font').querySelectorAll('optgroup')].flatMap(g => [
            Object.assign(document.createElement('span'), { className: 'slot', textContent: g.label }),
            ...[...g.querySelectorAll('option')].map(fontButton),
        ])
    );
    const fontAllUI = () => {
        const open = !$('fontGrid').classList.contains('hidden');
        $('fontAll').textContent = open ? '접기' : `전체 ${fontOptions.length}개 보기`;
        $('fontAll').setAttribute('aria-expanded', String(open));
        show($('fontChips'), !open);
    };
    $('fontAll').addEventListener('click', () => {
        $('fontGrid').classList.toggle('hidden');
        fontAllUI();
        renderFonts();
    });
    fontAllUI();

    const setAnchor = segmented('anchorMode', v => {
        layer().anchor = v;
    });
    const setOutline = segmented('outlineMode', v => {
        layer().outline = v;
        outlineUI();
    });
    function outlineUI() {
        const m = layer().outline;
        setOutline(m);
        show($('strokeRow'), m !== 'none');
        show($('outerRow'), m === 'double');
        $('strokeLabel').textContent = m === 'double' ? '안쪽' : '색 · 두께';
    }

    $('timeOn').addEventListener('change', () => {
        if ($('timeOn').checked && +$('tTo').value <= +$('tFrom').value) {
            const now = media.currentTime || 0;
            $('tFrom').value = round2(now);
            $('tTo').value = round2(Math.min(media.duration || now + 1, now + 1));
        }
        show($('timeGroup'), $('timeOn').checked);
    });
    $('setFrom').addEventListener('click', () => {
        $('tFrom').value = round2(media.currentTime);
        saveLayer();
    });
    $('setTo').addEventListener('click', () => {
        $('tTo').value = round2(media.currentTime);
        saveLayer();
    });

    const fontSpec = (L, px) => `${L.weight} ${px}px ${L.font}`;
    let webFonts = null;
    function loadWebFonts() {
        webFonts ||= new Promise(resolve => {
            const link = $('webFonts');
            link.onload = link.onerror = resolve; // 못 받으면 기본 글꼴로 이어 간다
            link.rel = 'stylesheet';
            link.href = link.dataset.href;
        });
        return webFonts;
    }
    new IntersectionObserver((entries, seen) => {
        if (!entries.some(e => e.isIntersecting)) return;
        seen.disconnect();
        loadWebFonts();
    }).observe($('fontChips'));
    async function ensureFont() {
        if (!layers.some(L => L.text.trim())) return;
        try {
            await loadWebFonts();
            await Promise.all(layers.map(L => document.fonts.load(fontSpec(L, 40), L.text || '가A')));
        } catch {}
    }

    // ---------- 고른 글자만 색 바꾸기 ----------
    function updateSel() {
        const ta = $('text');
        state.sel = { s: ta.selectionStart, e: ta.selectionEnd };
        const n = state.sel.e - state.sel.s;
        $('selInfo').textContent =
            n > 0
                ? `${n}글자 고름 · 글자 색을 고르면 이 글자만 바뀌어요`
                : '글자를 드래그해서 고르면 그 글자만 색을 바꿀 수 있어요';
        $('selInfo').classList.toggle('warn', n > 0);
        $('colorLabel').textContent = n > 0 ? `고른 ${n}글자만` : '기본 색';
        show($('selClear'), n > 0 || layer().colors.some(c => c));
    }
    ['select', 'keyup', 'mouseup', 'input', 'focus'].forEach(t => $('text').addEventListener(t, updateSel));
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === $('text')) updateSel();
    });

    function paintSelection(color) {
        const L = layer(),
            { s, e } = state.sel;
        if (e <= s) {
            $('selInfo').textContent = '먼저 텍스트를 드래그해서 선택하세요';
            return;
        }
        L.colors = Array.from({ length: L.text.length }, (_, i) => (i >= s && i < e ? color : (L.colors[i] ?? null)));
    }
    // 글자를 골라 둔 채 글자 색을 바꾸면 그 글자만 칠하고 기본 글자색은 그대로 둔다.
    // 텍스트 카드의 저장(이 위의 부모 리스너)보다 먼저 받아 막는다.
    $('color').addEventListener('input', e => {
        if (state.sel.e <= state.sel.s) return;
        e.stopPropagation();
        paintSelection($('color').value);
        $('color').value = layer().color;
        $('color')._mark();
        updateSel();
        requestDraw();
    });
    $('selClear').addEventListener('click', () => {
        if (state.sel.e > state.sel.s) paintSelection(null);
        else layer().colors = [];
        updateSel();
        requestDraw();
    });
    // 버튼을 눌러도 텍스트 선택이 풀리지 않게
    $('selClear').addEventListener('mousedown', e => e.preventDefault());

    // ---------- 사진 테두리 ----------
    segmented('frameMode', v => {
        state.frame = v;
        show($('frameRow'), v !== 'none');
        show($('frameOuterRow'), v === 'double');
        $('frameLabel').textContent = v === 'double' ? '안쪽' : '색 · 두께';
    });

    // ---------- 그리기 ----------
    function readOpts() {
        return {
            fit: $('fit').value,
            bg: $('bg').value,
            clear: $('bgClear').checked,
            key: $('keyOn').checked ? keySpec() : null,
            // 선명하게: 이웃과의 차이를 0.25배 더 벌린다. 더 세게 하면 테두리가 번들거리고 움직일 때 자글자글해져 두지 않는다
            sharp: $('sharp').checked ? 0.25 : 0,
            fine: $('fineScale').checked,
            radius: $('radiusOn').checked ? Math.max(0, +$('radius').value || 0) : 0,
            frame: state.frame,
            frameW: state.frame === 'none' ? 0 : +$('frameW').value,
            frameOuterW: state.frame === 'double' ? +$('frameOuterW').value : 0,
            frameColor: $('frameColor').value,
            frameOuterColor: $('frameOuterColor').value,
        };
    }

    // ---------- 투명색(고른 색을 투명하게) ----------
    function keySpec() {
        const v = $('keyColor').value;
        return {
            r: parseInt(v.slice(1, 3), 16),
            g: parseInt(v.slice(3, 5), 16),
            b: parseInt(v.slice(5, 7), 16),
            tol: clamp(+$('keyTol').value || 0, 0, 100) / 100,
            outside: $('keyArea').value === 'outside',
        };
    }
    const procCanvas = document.createElement('canvas');
    const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });
    // 그림(영상·움짤·사진)을 출력 크기로 줄여 그린다. 선명하게·투명색이 켜져 있으면 줄인 그림의 점을 고친 뒤 얹는다.
    // 글자·테두리는 이 뒤에 그려서 손대지 않는다.
    // fine: 깔끔하게 줄이기(lanczosScale). 줄일 때만 쓴다
    function drawSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, k, sharp, fine) {
        const kw = Math.max(1, Math.round(dw)),
            kh = Math.max(1, Math.round(dh));
        const lanczos = fine && (sw > kw * 1.01 || sh > kh * 1.01);
        if (!k && !sharp && !lanczos) return drawScaled(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh);
        if (procCanvas.width !== kw || procCanvas.height !== kh) {
            procCanvas.width = kw;
            procCanvas.height = kh;
        }
        procCtx.clearRect(0, 0, kw, kh);
        let img;
        if (lanczos) img = lanczosScale(src, sx, sy, sw, sh, kw, kh);
        else {
            drawScaled(procCtx, src, sx, sy, sw, sh, 0, 0, kw, kh);
            img = procCtx.getImageData(0, 0, kw, kh);
        }
        if (sharp) sharpen(img, sharp);
        if (k) keyOut(img, k);
        procCtx.putImageData(img, 0, 0);
        ctx.drawImage(procCanvas, dx, dy, dw, dh);
    }
    // 투명한 원본의 색만 담는 그림(WebP 손실 압축용): 윤곽 색을 바깥으로 조금 번지게 하고 여러 번 겹쳐,
    // 반투명한 윤곽에 뒤의 여백 색이 비치지 않게 한다
    const bleedCanvas = document.createElement('canvas');
    function bleedSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, o) {
        bleedCanvas.width = Math.max(1, Math.round(dw)); // 크기를 다시 넣으면 비워진다
        bleedCanvas.height = Math.max(1, Math.round(dh));
        const bctx = bleedCanvas.getContext('2d');
        drawSource(bctx, src, sx, sy, sw, sh, 0, 0, bleedCanvas.width, bleedCanvas.height, null, o.sharp, o.fine);
        for (const step of [4, 2, 1])
            for (let i = 0; i < 9; i++)
                ctx.drawImage(bleedCanvas, dx + ((i % 3) - 1) * step, dy + (Math.floor(i / 3) - 1) * step, dw, dh);
        for (let i = 0; i < 8; i++) ctx.drawImage(bleedCanvas, dx, dy, dw, dh);
    }
    // 선명하게: 점마다 상하좌우 이웃과의 차이를 amount배 더 벌린다(언샤프 마스크와 같은 효과). 알파는 그대로.
    function sharpen(img, amount) {
        const { width: w, height: h, data: d } = img;
        const src = new Uint8ClampedArray(d);
        const row = w * 4;
        for (let y = 0; y < h; y++) {
            const up = y > 0 ? -row : 0,
                down = y < h - 1 ? row : 0;
            for (let x = 0; x < w; x++) {
                const i = y * row + x * 4;
                const left = x > 0 ? -4 : 0,
                    right = x < w - 1 ? 4 : 0;
                for (let c = 0; c < 3; c++) {
                    const v = src[i + c];
                    const around = src[i + up + c] + src[i + down + c] + src[i + left + c] + src[i + right + c];
                    d[i + c] = v + amount * (4 * v - around);
                }
            }
        }
    }
    // 투명색: 고른 색과 가까운 점일수록 투명하게(경계는 조금 부드럽게).
    // outside면 그림 가장자리에서 이어진 곳만 지워, 윤곽 안쪽의 같은 색(흰 옷·눈 등)은 남긴다
    function keyOut(img, k) {
        const d = img.data;
        const max = 441.673; // RGB 거리 최댓값
        const lo = k.tol * max,
            soft = 0.08 * max;
        // 점마다 남길 정도(0 지움 ~ 1 그대로). 원래 투명한 점은 배경으로 본다
        const keep = new Float32Array(d.length / 4);
        for (let i = 0, p = 0; i < d.length; i += 4, p++) {
            const dr = d[i] - k.r,
                dg = d[i + 1] - k.g,
                db = d[i + 2] - k.b;
            keep[p] = d[i + 3] ? clamp((Math.sqrt(dr * dr + dg * dg + db * db) - lo) / soft, 0, 1) : 0;
        }
        const outside = k.outside && connectedToEdge(keep, img.width, img.height);
        for (let p = 0; p < keep.length; p++) {
            if (keep[p] < 1 && (!outside || outside[p])) d[p * 4 + 3] = Math.round(d[p * 4 + 3] * keep[p]);
        }
    }
    // 가장자리에서 이어진 지울 점을 1로 표시한다. 반쯤 지워지는 경계 점에서는 덜 지워지는 쪽으로만 나아가,
    // 흐린 윤곽을 넘어 안쪽으로 새지 않는다
    function connectedToEdge(keep, w, h) {
        const seen = new Uint8Array(keep.length);
        const queue = new Uint32Array(keep.length);
        let end = 0;
        const visit = (p, from) => {
            if (seen[p] || keep[p] >= 1 || keep[p] < from) return;
            seen[p] = 1;
            queue[end++] = p;
        };
        for (let x = 0; x < w; x++) {
            visit(x, 0);
            visit((h - 1) * w + x, 0);
        }
        for (let y = 0; y < h; y++) {
            visit(y * w, 0);
            visit(y * w + w - 1, 0);
        }
        for (let i = 0; i < end; i++) {
            const p = queue[i],
                x = p % w,
                from = keep[p];
            if (x > 0) visit(p - 1, from);
            if (x < w - 1) visit(p + 1, from);
            if (p >= w) visit(p - w, from);
            if (p < keep.length - w) visit(p + w, from);
        }
        return seen;
    }

    function drawText(ctx, w, h, L, t, o) {
        L._visible = false;
        // 사진에는 시간이 없어 '특정 시간에만 보이기'를 따지지 않는다
        if (!L.text.trim() || (L.timeOn && !media.still && (t < L.tFrom || t > L.tTo))) return;
        const lines = L.text.split('\n');
        const n = lines.length;
        const size = Math.max(1, L.fsize);
        const lh = size * 1.22;
        ctx.font = fontSpec(L, size);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const sw = L.outline !== 'none' ? L.strokeW : 0;
        const ow = L.outline === 'double' ? L.outerW : 0;
        const pad = sw + ow;
        const metrics = lines.map(l => ctx.measureText(l || ' '));
        const asc = Math.max(...metrics.map(m => m.actualBoundingBoxAscent || size / 2));
        const desc = Math.max(...metrics.map(m => m.actualBoundingBoxDescent || size / 2));
        const maxW = Math.max(...metrics.map(m => m.width));

        let x = L.x * w;
        let y0 = L.y * h - ((n - 1) * lh) / 2;
        if (L.anchor) {
            const margin = o.frameW + o.frameOuterW + L.margin;
            x = w / 2;
            if (L.anchor === 'top') y0 = margin + pad + asc;
            else if (L.anchor === 'bottom') y0 = h - margin - pad - desc - (n - 1) * lh;
            else y0 = (h - (asc + (n - 1) * lh + desc)) / 2 + asc;
        }
        const strokeLines = (width, color) => {
            ctx.lineWidth = width * 2; // 선의 절반은 글자에 덮이므로 두 배로 그림
            ctx.strokeStyle = color;
            lines.forEach((ln, i) => ctx.strokeText(ln, x, y0 + i * lh));
        };
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        if (ow > 0) strokeLines(sw + ow, L.outerColor);
        if (sw > 0) strokeLines(sw, L.strokeColor);

        let gi = 0;
        lines.forEach((ln, i) => {
            const y = y0 + i * lh;
            const cols = L.colors.slice(gi, gi + ln.length);
            gi += ln.length + 1;
            if (!cols.some(Boolean)) {
                ctx.fillStyle = L.color;
                ctx.fillText(ln, x, y);
                return;
            }
            const left = x - ctx.measureText(ln).width / 2;
            ctx.textAlign = 'left';
            for (let j = 0; j < ln.length;) {
                const c = cols[j] || L.color;
                let k = j + 1;
                while (k < ln.length && (cols[k] || L.color) === c) k++;
                ctx.fillStyle = c;
                ctx.fillText(ln.slice(j, k), left + ctx.measureText(ln.slice(0, j)).width, y);
                j = k;
            }
            ctx.textAlign = 'center';
        });

        L._visible = true;
        L._cx = x;
        L._cy = y0 + ((n - 1) * lh) / 2;
        L._box = {
            x1: x - maxW / 2 - pad,
            y1: y0 - asc - pad,
            x2: x + maxW / 2 + pad,
            y2: y0 + (n - 1) * lh + desc + pad,
        };
    }

    // 깔끔하게 줄이기: 원본 크기 그림에서 바로 Lanczos(3)로 줄인다. 캔버스로 줄이면(drawScaled) 촘촘한 무늬(체크무늬·철망·
    // 화면)가 물결무늬로 남는데 이건 거의 없애고 조금 더 또렷하다. 대신 한 장에 수십 ms(1080×1080 → 200×200에 60ms쯤).
    // 캔버스로 먼저 반쯤 줄인 뒤 Lanczos를 하면 빠르지만 그 단계에서 물결무늬가 생겨 소용없다.
    // 투명한 곳의 색이 번지지 않게 알파를 곱한 색으로 섞는다. 줄인 ImageData를 돌려준다
    const lanczosSrc = document.createElement('canvas');
    const lanczosTaps = new Map();
    function lanczosWeights(src, dst) {
        const key = `${src}>${dst}`;
        let t = lanczosTaps.get(key);
        if (t) return t;
        const s = src / dst,
            sup = 3 * s,
            n = Math.ceil(sup) * 2 + 1;
        const idx = new Int32Array(dst * n),
            wt = new Float32Array(dst * n);
        for (let i = 0; i < dst; i++) {
            const c = (i + 0.5) * s - 0.5,
                a = Math.ceil(c - sup);
            let sum = 0;
            for (let k = 0; k < n; k++) {
                const j = a + k,
                    x = (j - c) / s;
                const v =
                    x === 0
                        ? 1
                        : Math.abs(x) >= 3
                          ? 0
                          : (3 * Math.sin(Math.PI * x) * Math.sin((Math.PI * x) / 3)) / (Math.PI * Math.PI * x * x);
                idx[i * n + k] = clamp(j, 0, src - 1);
                wt[i * n + k] = v;
                sum += v;
            }
            for (let k = 0; k < n; k++) wt[i * n + k] /= sum;
        }
        t = { idx, wt, n };
        if (lanczosTaps.size > 8) lanczosTaps.clear();
        lanczosTaps.set(key, t);
        return t;
    }
    function lanczosScale(src, sx, sy, sw, sh, w, h) {
        const W = Math.max(1, Math.round(sw)),
            H = Math.max(1, Math.round(sh));
        if (lanczosSrc.width !== W || lanczosSrc.height !== H) {
            lanczosSrc.width = W;
            lanczosSrc.height = H;
        }
        const sctx = lanczosSrc.getContext('2d', { willReadFrequently: true });
        sctx.clearRect(0, 0, W, H);
        sctx.drawImage(src, sx, sy, sw, sh, 0, 0, W, H);
        const px = sctx.getImageData(0, 0, W, H).data;
        const X = lanczosWeights(W, w),
            Y = lanczosWeights(H, h);
        let opaque = true;
        for (let i = 3; i < px.length; i += 4)
            if (px[i] !== 255) {
                opaque = false;
                break;
            }
        if (opaque) return lanczosOpaque(px, W, H, w, h, X, Y);
        // 가로로 먼저 줄인다(알파를 곱한 색)
        const tmp = new Float32Array(w * H * 4);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < w; x++) {
                let r = 0,
                    g = 0,
                    b = 0,
                    a = 0;
                for (let k = 0, q = x * X.n; k < X.n; k++, q++) {
                    const o = (y * W + X.idx[q]) * 4,
                        v = X.wt[q] * px[o + 3];
                    r += px[o] * v;
                    g += px[o + 1] * v;
                    b += px[o + 2] * v;
                    a += v;
                }
                const o = (y * w + x) * 4;
                tmp[o] = r;
                tmp[o + 1] = g;
                tmp[o + 2] = b;
                tmp[o + 3] = a;
            }
        const out = new ImageData(w, h);
        const d = out.data;
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
                let r = 0,
                    g = 0,
                    b = 0,
                    a = 0;
                for (let k = 0, q = y * Y.n; k < Y.n; k++, q++) {
                    const o = (Y.idx[q] * w + x) * 4,
                        v = Y.wt[q];
                    r += tmp[o] * v;
                    g += tmp[o + 1] * v;
                    b += tmp[o + 2] * v;
                    a += tmp[o + 3] * v;
                }
                const o = (y * w + x) * 4;
                if (a > 0.5) {
                    d[o] = r / a;
                    d[o + 1] = g / a;
                    d[o + 2] = b / a;
                }
                d[o + 3] = a;
            }
        return out;
    }
    // 투명한 곳이 없으면(영상 대부분) 알파 계산을 빼서 더 빠르게
    function lanczosOpaque(px, W, H, w, h, X, Y) {
        const tmp = new Float32Array(w * H * 3);
        for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < w; x++) {
                let r = 0,
                    g = 0,
                    b = 0;
                for (let k = 0, q = x * X.n; k < X.n; k++, q++) {
                    const o = (row + X.idx[q]) * 4,
                        v = X.wt[q];
                    r += px[o] * v;
                    g += px[o + 1] * v;
                    b += px[o + 2] * v;
                }
                const o = (y * w + x) * 3;
                tmp[o] = r;
                tmp[o + 1] = g;
                tmp[o + 2] = b;
            }
        }
        const out = new ImageData(w, h);
        const d = out.data;
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
                let r = 0,
                    g = 0,
                    b = 0;
                for (let k = 0, q = y * Y.n; k < Y.n; k++, q++) {
                    const o = (Y.idx[q] * w + x) * 3,
                        v = Y.wt[q];
                    r += tmp[o] * v;
                    g += tmp[o + 1] * v;
                    b += tmp[o + 2] * v;
                }
                const o = (y * w + x) * 4;
                d[o] = r;
                d[o + 1] = g;
                d[o + 2] = b;
                d[o + 3] = 255;
            }
        return out;
    }
    const stepCanvases = [document.createElement('canvas'), document.createElement('canvas')];
    // 크게 줄일 때 한 번에 줄이면 점을 건너뛰어 뭉개진다. 반씩 여러 번 줄이되, 비율이 딱 떨어지지 않는 한 번은
    // 맨 처음(큰 크기)에 하고 나머지는 정확히 반씩 줄인다. 어중간한 축소를 마지막(작은 크기)에 하면 그 흐림이
    // 그대로 남는다(예: 1080→540→270→200보다 1080→800→400→200이 또렷하다. 400으로 뽑았다 200으로 줄인 것과 같음).
    function drawScaled(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh) {
        let k = 0;
        while (sw / 2 ** (k + 1) >= dw && sh / 2 ** (k + 1) >= dh) k++;
        for (let i = k; i >= 1; i--) {
            const nw = Math.max(1, Math.round(dw * 2 ** i)),
                nh = Math.max(1, Math.round(dh * 2 ** i));
            const t = stepCanvases[i % 2];
            if (t.width !== nw || t.height !== nh) {
                t.width = nw;
                t.height = nh;
            }
            const tc = t.getContext('2d');
            tc.clearRect(0, 0, nw, nh);
            tc.imageSmoothingQuality = 'high';
            tc.drawImage(src, sx, sy, sw, sh, 0, 0, nw, nh);
            src = t;
            sx = 0;
            sy = 0;
            sw = nw;
            sh = nh;
        }
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    }

    // clip=false: 모서리 바깥까지 채운 그림(투명 없음). 압축용 색을 얻을 때만 쓴다.
    // 투명(여백 투명·투명색)도 clip=false 쪽은 채워 둔다: 여백 자리엔 그림을 늘려 깔아 가장자리 색이 번지지 않게 하고,
    // 투명색으로 지운 자리는 원래 색을 그대로 둔다(투명도는 clip=true 쪽 그림에서 가져간다).
    // src: 원본 크기 그림(변환 중 잡아 둔 영상 프레임). 없으면 지금 화면.
    function drawFrame(ctx, w, h, t, o = readOpts(), clip = true, src = media.image) {
        const c = state.crop || { x: 0, y: 0, w: media.width, h: media.height };
        let sx = c.x,
            sy = c.y,
            sw = c.w,
            sh = c.h,
            dx = 0,
            dy = 0,
            dw = w,
            dh = h;
        if (o.fit === 'cover') {
            const s = Math.max(w / c.w, h / c.h);
            sw = w / s;
            sh = h / s;
            sx += (c.w - sw) / 2;
            sy += (c.h - sh) / 2;
        } else if (o.fit === 'contain') {
            const s = Math.min(w / c.w, h / c.h);
            dw = c.w * s;
            dh = c.h * s;
            dx = (w - dw) / 2;
            dy = (h - dh) / 2;
        }
        const r = Math.min(o.radius, Math.min(w, h) / 2);
        const shape = new Path2D();
        if (r > 0 && shape.roundRect) shape.roundRect(0, 0, w, h, r);
        else shape.rect(0, 0, w, h);

        ctx.clearRect(0, 0, w, h);
        ctx.save();
        if (clip) ctx.clip(shape);
        if (!clip || !o.clear) {
            ctx.fillStyle = o.bg;
            ctx.fillRect(0, 0, w, h);
        }
        if (!clip && o.clear) drawScaled(ctx, src, c.x, c.y, c.w, c.h, 0, 0, w, h);
        // 투명색은 투명도를 가져가는 쪽(clip)에만. 지운 자리가 여백 색이 아니라 투명이 되게 그림 자리를 비운다
        const key = clip ? o.key : null;
        if (key || (clip && media.alpha)) ctx.clearRect(dx, dy, dw, dh);
        if (!clip && media.alpha) bleedSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, o);
        else drawSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, key, o.sharp, o.fine);
        if (o.frame !== 'none') {
            // 클립 안쪽 절반만 보이므로 두께를 두 배로 그림 → 출력 크기는 그대로
            ctx.lineJoin = 'round';
            ctx.lineWidth = (o.frameW + o.frameOuterW) * 2;
            ctx.strokeStyle = o.frameColor;
            ctx.stroke(shape);
            if (o.frameOuterW > 0) {
                ctx.lineWidth = o.frameOuterW * 2;
                ctx.strokeStyle = o.frameOuterColor;
                ctx.stroke(shape);
            }
        }
        ctx.restore();
        layers.forEach(L => drawText(ctx, w, h, L, t, o));
    }

    // ---------- 미리보기 ----------
    let previewRequest = null;
    let videoFrameRequest = null;
    function stopPreview() {
        if (previewRequest !== null) cancelAnimationFrame(previewRequest);
        if (videoFrameRequest !== null) video.cancelVideoFrameCallback(videoFrameRequest);
        previewRequest = videoFrameRequest = null;
    }
    const requestDraw = () => {
        if (!state.loaded || state.converting || !state.active || document.hidden) return;
        if (media.paused && videoFrameRequest !== null) {
            video.cancelVideoFrameCallback(videoFrameRequest);
            videoFrameRequest = null;
        }
        if (previewRequest === null) previewRequest = requestAnimationFrame(loop);
    };
    ['input', 'change', 'click', 'pointerdown', 'keyup'].forEach(t => document.addEventListener(t, requestDraw, true));
    ['seeked', 'loadeddata', 'timeupdate', 'pause', 'play'].forEach(t => video.addEventListener(t, requestDraw));
    document.fonts.addEventListener('loadingdone', requestDraw);
    window.addEventListener('resize', requestDraw);

    function loop() {
        previewRequest = null;
        if (!state.loaded || state.converting || !state.active || document.hidden) return;
        if (!media.paused) {
            if (media.currentTime >= +$('end').value) media.currentTime = +$('start').value;
            if (media.kind === 'video' && video.requestVideoFrameCallback) {
                if (videoFrameRequest === null)
                    videoFrameRequest = video.requestVideoFrameCallback(() => {
                        videoFrameRequest = null;
                        requestDraw();
                    });
            } else requestDraw();
        }
        $('timeLabel').textContent = `${media.currentTime.toFixed(2)} / ${media.duration.toFixed(2)}초`;
        $('playhead').style.left = `${clamp(media.currentTime / (media.duration || 1), 0, 1) * 100}%`;
        if (state.cropEditing) return drawCropEditor();

        const { w, h } = outSize();
        if (pv.width !== w || pv.height !== h) {
            pv.width = w;
            pv.height = h;
        }
        // 깔끔하게 줄이기는 한 장에 수십 ms라 재생 중이나 변환 중(영상을 장면마다 옮겨 다시 그려진다) 미리보기에선 빼고
        // 멈췄을 때만 보여 준다
        const playing = state.converting || (media.kind === 'image' ? !!media.playing : !video.paused);
        const o = readOpts();
        drawFrame(pctx, w, h, media.currentTime, playing ? { ...o, fine: false } : o);
        const b = layer()._box;
        if (layers.length > 1 && layer()._visible) {
            const dash = Math.max(3, w / 80);
            pctx.save();
            pctx.setLineDash([dash, dash]);
            pctx.lineWidth = Math.max(1, w / 300);
            pctx.strokeStyle = '#7c9cff';
            pctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
            pctx.restore();
        }
    }

    function updateActivity() {
        if (!state.active || document.hidden) {
            media.pause();
            cancelConversion();
            stopPreview();
        } else requestDraw();
    }
    document.addEventListener('visibilitychange', updateActivity);
    window.addEventListener('message', event => {
        if (
            event.source !== window.parent ||
            event.origin !== location.origin ||
            event.data?.type !== 'webp-visibility'
        )
            return;
        state.active = event.data.active === true;
        updateActivity();
    });
    window.addEventListener('pagehide', event => {
        media.pause();
        cancelConversion();
        stopPreview();
        if (!event.persisted) {
            state.sourceController?.abort();
            media.release();
            if (state.srcURL) URL.revokeObjectURL(state.srcURL);
            state.resultURLs.forEach(u => URL.revokeObjectURL(u));
        }
    });
    window.addEventListener('pageshow', updateActivity);

    // 텍스트를 누르면 선택, 빈 곳을 누르면 선택된 텍스트를 그 자리로 옮김
    let textDrag = null,
        cropDrag = null;
    function canvasPoint(e) {
        const r = pv.getBoundingClientRect();
        return { x: ((e.clientX - r.left) / r.width) * pv.width, y: ((e.clientY - r.top) / r.height) * pv.height };
    }
    function moveText(p) {
        const L = layer();
        L.x = clamp((p.x + textDrag.ox) / pv.width, 0, 1);
        L.y = clamp((p.y + textDrag.oy) / pv.height, 0, 1);
        if (L.anchor) {
            L.anchor = null;
            setAnchor(null);
        }
    }
    // 투명색 '화면에서 찍기': 투명색을 끈 채로 그린 그림에서 누른 곳의 색을 고른다
    function setPicking(on) {
        state.picking = on;
        $('keyPick').setAttribute('aria-pressed', String(on));
        pv.parentElement.classList.toggle('picking', on);
        $('previewHint').textContent = on ? '투명하게 할 색을 미리보기에서 눌러요' : '텍스트를 끌어서 옮겨요';
    }
    $('keyPick').addEventListener('click', () => {
        if (!state.loaded) return;
        if (state.cropEditing) $('cropToggle').click();
        setPicking(!state.picking);
    });
    function pickKeyColor(e) {
        const p = canvasPoint(e);
        const c = Object.assign(document.createElement('canvas'), { width: pv.width, height: pv.height });
        const cx = c.getContext('2d', { willReadFrequently: true });
        drawFrame(cx, c.width, c.height, media.currentTime, { ...readOpts(), key: null, clear: false });
        const [r, g, b] = cx.getImageData(
            clamp(Math.floor(p.x), 0, c.width - 1),
            clamp(Math.floor(p.y), 0, c.height - 1),
            1,
            1
        ).data;
        $('keyColor').value = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
        $('keyColor').dispatchEvent(new Event('input', { bubbles: true }));
        $('keyOn').checked = true;
        setPicking(false);
        requestDraw();
    }
    pv.addEventListener('pointerdown', e => {
        if (state.converting) return;
        if (state.picking) return pickKeyColor(e);
        pv.setPointerCapture(e.pointerId);
        if (state.cropEditing) return cropPointerDown(e);
        const p = canvasPoint(e);
        const hit = layers.findLastIndex(
            ({ _visible, _box: b }) => _visible && p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2
        );
        if (hit >= 0 && hit !== cur) {
            cur = hit;
            loadLayer();
        }
        if (hit >= 0) textDrag = { ox: layer()._cx - p.x, oy: layer()._cy - p.y };
        else {
            textDrag = { ox: 0, oy: 0 };
            moveText(p);
        }
    });
    pv.addEventListener('pointermove', e => {
        if (state.cropEditing) cropPointerMove(e);
        else if (textDrag) moveText(canvasPoint(e));
        if (textDrag || cropDrag) requestDraw();
    });
    ['pointerup', 'pointercancel'].forEach(t =>
        pv.addEventListener(t, () => {
            textDrag = cropDrag = null;
        })
    );

    // ---------- 자르기 (state.crop은 원본 픽셀 기준) ----------
    const cropScale = () => Math.min(1, 800 / Math.max(media.width, media.height));
    const handleSize = () => (14 * pv.width) / (pv.getBoundingClientRect().width || pv.width);

    // 중심을 유지한 채 비율 R로 맞추고 원본 안에 들어가게 함
    function fitRatio(c, R) {
        const vw = media.width,
            vh = media.height;
        let w = c.w,
            h = c.h;
        if (w / h > R) w = h * R;
        else h = w / R;
        if (w > vw) {
            w = vw;
            h = w / R;
        }
        if (h > vh) {
            h = vh;
            w = h * R;
        }
        return { x: clamp(c.x + (c.w - w) / 2, 0, vw - w), y: clamp(c.y + (c.h - h) / 2, 0, vh - h), w, h };
    }
    function cropUI() {
        const c = state.crop;
        show($('cropNums'), !!c);
        if (c)
            for (const [id, v] of [
                ['cropX', c.x],
                ['cropY', c.y],
                ['cropW', c.w],
                ['cropH', c.h],
            ])
                if (document.activeElement !== $(id)) $(id).value = Math.round(v);
        $('cropReset').disabled = !c;
        show($('cropCustom'), $('cropRatio').value === 'custom');
        show($('cropLockWrap'), state.cropEditing);
        $('cropToggle').textContent = state.cropEditing ? '자르기 완료' : '영역 정하기';
        $('previewHint').textContent = state.cropEditing
            ? '박스를 끌어 옮기고 모서리로 크기 조절 · 바깥을 끌면 새로 그려요'
            : '텍스트를 끌어서 옮겨요';
        updateInfo();
    }
    $('cropToggle').addEventListener('click', () => {
        if (!state.loaded) return;
        state.cropEditing = !state.cropEditing;
        if (state.cropEditing && !state.crop) {
            const full = { x: 0, y: 0, w: media.width, h: media.height };
            const R = cropRatio();
            state.crop = R ? fitRatio(full, R) : full;
        }
        cropUI();
    });
    $('cropReset').addEventListener('click', () => {
        state.crop = null;
        state.cropEditing = false;
        cropUI();
    });
    // 비율을 바꾸면 지금 박스 가운데를 기준으로 그 비율의 가장 큰 박스로 다시 잡는다(바꿀수록 작아지지 않게)
    $('cropRatio').addEventListener('change', () => {
        const R = cropRatio();
        if (!state.crop || !R) return cropUI();
        const W = media.width,
            H = media.height;
        let w = W,
            h = W / R;
        if (h > H) {
            h = H;
            w = H * R;
        }
        const cx = state.crop.x + state.crop.w / 2,
            cy = state.crop.y + state.crop.h / 2;
        state.crop = { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
        cropUI();
    });

    function setCrop(x, y, w, h, keep) {
        const vw = media.width,
            vh = media.height;
        w = clamp(w, 8, vw);
        h = clamp(h, 8, vh);
        const R = cropRatio();
        if (R) {
            if (keep === 'h') w = h * R;
            else h = w / R;
            if (w > vw) {
                w = vw;
                h = w / R;
            }
            if (h > vh) {
                h = vh;
                w = h * R;
            }
        }
        state.crop = { x: clamp(x, 0, vw - w), y: clamp(y, 0, vh - h), w, h };
        cropUI();
    }
    ['cropX', 'cropY', 'cropW', 'cropH'].forEach(id => {
        $(id).addEventListener('input', () => {
            if ($(id).value === '' || !state.crop) return;
            setCrop(
                +$('cropX').value,
                +$('cropY').value,
                +$('cropW').value,
                +$('cropH').value,
                id === 'cropH' ? 'h' : 'w'
            );
        });
        $(id).addEventListener('blur', () => setTimeout(cropUI));
    });

    function drawCropEditor() {
        const s = cropScale();
        const W = Math.round(media.width * s),
            H = Math.round(media.height * s);
        if (pv.width !== W || pv.height !== H) {
            pv.width = W;
            pv.height = H;
        }
        pctx.imageSmoothingQuality = 'high';
        pctx.drawImage(media.image, 0, 0, W, H);
        const { x, y, w, h } = Object.fromEntries(Object.entries(state.crop).map(([k, v]) => [k, v * s]));
        pctx.save();
        pctx.fillStyle = 'rgba(0,0,0,0.6)';
        pctx.beginPath();
        pctx.rect(0, 0, W, H);
        pctx.rect(x, y, w, h);
        pctx.fill('evenodd');
        pctx.strokeStyle = 'rgba(255,255,255,0.35)';
        pctx.lineWidth = 1;
        pctx.beginPath();
        for (const k of [1, 2]) {
            pctx.moveTo(x + (w * k) / 3, y);
            pctx.lineTo(x + (w * k) / 3, y + h);
            pctx.moveTo(x, y + (h * k) / 3);
            pctx.lineTo(x + w, y + (h * k) / 3);
        }
        pctx.stroke();
        pctx.strokeStyle = pctx.fillStyle = '#fff';
        pctx.lineWidth = Math.max(1.5, W / 400);
        pctx.strokeRect(x, y, w, h);
        const hs = handleSize();
        for (const [hx, hy] of [
            [x, y],
            [x + w, y],
            [x, y + h],
            [x + w, y + h],
        ])
            pctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
        pctx.restore();
    }

    function cropPoint(e) {
        const s = cropScale(),
            p = canvasPoint(e);
        return { x: clamp(p.x / s, 0, media.width), y: clamp(p.y / s, 0, media.height) };
    }
    function cropPointerDown(e) {
        const p = cropPoint(e),
            c = state.crop,
            tol = handleSize() / cropScale();
        const corners = [
            [c.x, c.y],
            [c.x + c.w, c.y],
            [c.x, c.y + c.h],
            [c.x + c.w, c.y + c.h],
        ];
        const k = corners.findIndex(([cx, cy]) => Math.abs(p.x - cx) <= tol && Math.abs(p.y - cy) <= tol);
        if (k >= 0) {
            const [fx, fy] = corners[3 - k]; // 반대쪽 모서리를 고정점으로
            cropDrag = { fx, fy };
        } else if (p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h) {
            cropDrag = { ox: p.x - c.x, oy: p.y - c.y };
        } else {
            cropDrag = { fx: p.x, fy: p.y };
        }
    }
    function cropPointerMove(e) {
        if (!cropDrag) return;
        const p = cropPoint(e),
            c = state.crop;
        if ('ox' in cropDrag) return setCrop(p.x - cropDrag.ox, p.y - cropDrag.oy, c.w, c.h, 'w');
        const { fx, fy } = cropDrag;
        let w = Math.max(8, Math.abs(p.x - fx)),
            h = Math.max(8, Math.abs(p.y - fy));
        const R = cropRatio();
        if (R) {
            if (w / h > R) w = h * R;
            else h = w / R;
        }
        setCrop(p.x < fx ? fx - w : fx, p.y < fy ? fy - h : fy, w, h, 'w');
    }

    // ---------- 변환 ----------
    const COMMON_FPS = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 120];
    // 영상 한 프레임 길이(초): 소리 없이 잠깐 틀어 화면에 오른 프레임들의 시각으로 잰다. webm은 시각이 1ms 단위로
    // 반올림돼 있어 이어진 쌍만 평균하면 기기가 바빠 프레임을 놓쳤을 때 어긋난다. 그래서 놓친 프레임까지 세어 처음과
    // 끝 사이를 나누고, 남은 오차 안에 흔한 프레임 속도가 있으면 그 값으로 본다. 못 재면 0
    async function measureFrameDur(v, signal) {
        if (!v.requestVideoFrameCallback) return 0;
        const seen = [];
        await new Promise(resolve => {
            const timer = setTimeout(resolve, 1500);
            const done = () => {
                clearTimeout(timer);
                resolve();
            };
            const onFrame = (now, meta) => {
                seen.push(meta);
                if (seen.length >= 16 || signal.aborted) return done();
                v.requestVideoFrameCallback(onFrame);
            };
            v.requestVideoFrameCallback(onFrame);
            v.play().catch(done);
        });
        v.pause();
        const gaps = [];
        for (let i = 1; i < seen.length; i++)
            if (seen[i].presentedFrames - seen[i - 1].presentedFrames === 1)
                gaps.push(seen[i].mediaTime - seen[i - 1].mediaTime);
        if (gaps.length < 4) return 0;
        const d = gaps.reduce((a, b) => a + b, 0) / gaps.length;
        // 1/240초~1/5초만 믿는다. 프레임마다 간격이 크게 다르면(가변 프레임) 원본 프레임에 맞춰도 고르지 않으니 쓰지 않는다
        if (!(d > 1 / 240 && d < 0.2) || gaps.some(g => Math.abs(g - d) > d * 0.25)) return 0;
        const span = seen.at(-1).mediaTime - seen[0].mediaTime;
        let count = 0;
        for (let i = 1; i < seen.length; i++) count += Math.round((seen[i].mediaTime - seen[i - 1].mediaTime) / d);
        const exact = span / count;
        const near = COMMON_FPS.map(f => 1 / f).sort((a, b) => Math.abs(a - exact) - Math.abs(b - exact))[0];
        return Math.abs(near - exact) <= 0.001 / count ? near : exact;
    }
    // el(<video>)에서 action을 한 뒤 ready()가 참이 될 때까지 events를 기다린다. 오류·취소·시간 초과는 reject.
    function waitForMedia(el, events, action, signal, ready, timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) return reject(signal.reason);
            if (ready()) return resolve();
            let timer;
            const finish = error => {
                events.forEach(event => el.removeEventListener(event, done));
                el.removeEventListener('error', fail);
                signal?.removeEventListener('abort', abort);
                clearTimeout(timer);
                if (error) reject(error);
                else resolve();
            };
            const done = () => {
                if (ready()) finish();
            };
            const fail = () => finish(new Error('영상 탐색 중 오류가 발생했어요'));
            const abort = () => finish(signal.reason);
            events.forEach(event => el.addEventListener(event, done));
            el.addEventListener('error', fail);
            signal?.addEventListener('abort', abort, { once: true });
            timer = setTimeout(() => finish(new Error('영상 탐색 시간이 초과되었어요')), timeoutMs);
            try {
                action();
                done();
            } catch (error) {
                finish(error);
            }
        });
    }

    // 크롬은 seeked를 새 프레임이 화면에 오르기 전에 보내기도 해서, 그대로 그리면 앞 프레임이 찍힌다.
    // 새 프레임이 오를 때(requestVideoFrameCallback)까지 기다린다. 같은 프레임이면 안 올 수 있어 0.5초만.
    // 미리보기 영상에서 위치를 옮긴 뒤 오른 프레임의 정보(captureByPlaying이 놓친 프레임을 세는 기준)
    let lastSeekFrame;
    async function seekTo(el, t, signal) {
        if (el === video) lastSeekFrame = undefined;
        const shown = el.requestVideoFrameCallback
            ? new Promise(resolve => {
                  el.requestVideoFrameCallback((now, meta) => {
                      if (el === video) lastSeekFrame = meta;
                      resolve();
                  });
                  setTimeout(resolve, 500);
              })
            : null;
        // 재생을 멈춘 자리가 우연히 t와 같아도 화면에는 다음 프레임이 올라 있을 수 있어, 위치가 같아도 꼭 옮긴다
        let moved = false;
        await waitForMedia(
            el,
            ['seeked', 'loadeddata'],
            () => {
                el.currentTime = t;
                moved = true;
            },
            signal,
            () => moved && !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - t) < 0.001
        );
        if (shown) await shown;
    }

    const MAX_ENCODING = 6; // 동시에 걸어 둘 인코딩 수(그림 복사본이 그만큼 메모리에 남는다)
    // GIF 프레임 시간은 1/100초 단위이고 브라우저는 0.02초 미만을 0.1초로 늘려 보여 준다(그래서 초당 최대 50장)
    const GIF_MAX_FPS = 50;
    const FRAME_NUDGE = 0.002; // 초. 반올림 오차(0.5ms)보다 크고 120fps 한 프레임(8.3ms)보다 충분히 작다

    // 뽑을 프레임 목록 [{t: 그릴 시각(초), duration: 보일 시간(ms)}]. 길이는 구간 시작부터 누적해 반올림한다.
    // 영상은 fps 간격으로, 움짤은 원본 프레임과 간격 그대로(fps로 다시 뽑으면 간격이 들쭉날쭉하고 빠른 프레임이 빠진다).
    function framePlan(start, end, fps) {
        const ms = s => Math.round((s - start) * 1000);
        if (media.still) return [{ t: 0, duration: 0 }];
        const step = comboStep(fps);
        if (step) {
            // 원본 프레임 길이를 알면 프레임 한가운데서 뽑는다(경계 근처는 반올림에 따라 앞뒤 프레임이 잡힌다)
            const first = step.fd ? Math.round(start / step.fd) * step.fd + step.fd / 2 : start + FRAME_NUDGE;
            // 구간이 장면 하나의 5% 안쪽으로 모자라면 채운다(29.97장과 30장은 재는 오차보다 가까워 구분되지 않는다)
            const n = Math.max(1, Math.floor((end - start) / step.every + 0.05));
            return Array.from({ length: n }, (_, i) => ({
                t: Math.min(first + i * step.every, media.duration - 0.001),
                duration: step.show,
            }));
        }
        if (media.kind === 'image') {
            const plan = [];
            let from = 0;
            for (const f of media.frames) {
                const t = Math.max(start, from),
                    until = Math.min(end, f.end);
                from = f.end;
                if (until <= t || ms(until) === ms(t)) continue;
                plan.push({ t, duration: ms(until) - ms(t) });
            }
            return plan;
        }
        const n = Math.max(1, Math.floor((end - start) * fps));
        // 프레임 시각은 파일에 1ms 단위로 반올림돼 있어 i/fps가 경계에 걸리면 앞 프레임이 잡힌다(30fps→30fps에서
        // 3장마다 한 장 빠짐). FRAME_NUDGE만큼 프레임 안쪽에서 뽑는다.
        return Array.from({ length: n }, (_, i) => ({
            t: Math.min(start + i / fps + FRAME_NUDGE, media.duration - 0.001),
            duration: Math.round(((i + 1) * 1000) / fps) - Math.round((i * 1000) / fps),
        }));
    }

    // 영상을 한 번 재생하며 지나가는 프레임으로 times(오름차순, 초)를 그린다. 프레임마다 위치를 옮기면 그때마다
    // 키프레임부터 다시 풀어 느리다(1080p 3초에 19~48초). 프레임이 오를 때마다 VideoFrame으로 잡아 두고(hold),
    // 다음 프레임을 잡으면 그 앞 시각들을 hold로 그린다. 잡은 프레임은 제 시각(timestamp)을 들고 있어 콜백이 늦어
    // 다음 프레임이 잡혀도 알 수 있다. 사이에 놓친 프레임이 있을 수 있으면(잡은 프레임이 콜백의 프레임이 아니거나,
    // presentedFrames가 1보다 더 늘거나, droppedVideoFrames가 늘면) 그 시각들은 돌려줘 위치를 옮겨 뽑게 한다.
    // times[0]으로 옮겨(seekTo) 둔 뒤 부른다. render(i, src): i번째를 그린다. busy()가 참이면 잠깐 멈추고
    // drain()이 끝나면 이어 재생한다. 반환: 옮겨서 뽑을 번호들.
    // ordered({ rate })를 주면 순서대로만 그린다(장면을 차례로 받아 GIF를 만들 때): 처음 놓친 곳에서 멈추고 거기부터
    // 끝까지 돌려준다. 재생 속도는 ordered.rate에서 시작하고 줄인 속도를 거기 남겨 다음에 이어 쓴다.
    function captureByPlaying(times, render, busy, drain, signal, ordered = null) {
        return new Promise((resolve, reject) => {
            const missed = [];
            const dropped = () => video.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0;
            const grab = mediaTime => {
                const frame = new VideoFrame(video);
                const time = frame.timestamp / 1e6;
                return { frame, time, exact: mediaTime !== undefined && Math.abs(time - mediaTime) < 1e-4 };
            };
            let hold = grab(lastSeekFrame?.mediaTime),
                p = 0,
                presented = lastSeekFrame?.presentedFrames,
                lost = dropped(),
                request = null,
                timer = null,
                done = false,
                stopped = false;
            if (ordered) video.playbackRate = ordered.rate;
            // until 앞의 시각들: 이어진 프레임이면 hold로 그리고, 아니면 놓친 것으로(ordered면 거기서 멈춤)
            const take = (until, sure) => {
                for (; p < times.length && times[p] < until; p++) {
                    if (sure && times[p] >= hold.time) render(p, hold.frame);
                    else if (ordered) return (stopped = true);
                    else missed.push(p);
                }
            };
            const end = error => {
                if (done) return;
                done = true;
                if (request !== null) video.cancelVideoFrameCallback(request);
                clearTimeout(timer);
                video.removeEventListener('ended', onEnded);
                signal.removeEventListener('abort', onAbort);
                video.pause();
                video.playbackRate = 1;
                hold.frame.close();
                if (error) return reject(error);
                for (; p < times.length; p++) missed.push(p);
                resolve(missed);
            };
            // 2초 넘게 새 프레임이 없으면 멈춘 것으로 보고 남은 시각은 옮겨서 뽑는다
            const watch = () => {
                clearTimeout(timer);
                timer = setTimeout(() => end(), 2000);
            };
            const onFrame = async (now, meta) => {
                request = null;
                if (done) return;
                const next = grab(meta.mediaTime);
                const d = dropped();
                const sure = hold.exact && next.exact && meta.presentedFrames - presented === 1 && d === lost;
                take(next.time, sure);
                // 놓쳤으면 그리기·인코딩이 재생을 못 따라간 것이라 천천히 튼다(최소 1/4배속)
                if (!sure) video.playbackRate = Math.max(0.25, video.playbackRate / 2);
                if (ordered) ordered.rate = video.playbackRate;
                hold.frame.close();
                hold = next;
                presented = meta.presentedFrames;
                lost = d;
                if (stopped || p >= times.length) return end();
                request = video.requestVideoFrameCallback(onFrame);
                if (busy()) {
                    clearTimeout(timer);
                    video.pause();
                    await drain();
                    if (done) return;
                    // 멈췄다 다시 틀면 그 사이 프레임이 화면에 오르지 않고(presentedFrames·dropped도 안 늘고) 넘어갈 수
                    // 있다. 다음에 잡은 프레임 앞 시각들은 hold로 그리지 않고 옮겨서 뽑는다
                    hold.exact = false;
                    video.play().catch(() => end());
                }
                watch();
            };
            // 영상 끝까지 갔으면 마지막 프레임(hold)이 끝까지 보인다
            const onEnded = () => {
                take(Infinity, hold.exact && dropped() === lost);
                end();
            };
            const onAbort = () => end(signal.reason);
            video.addEventListener('ended', onEnded);
            signal.addEventListener('abort', onAbort, { once: true });
            request = video.requestVideoFrameCallback(onFrame);
            watch();
            video.play().catch(() => end());
        });
    }

    function cancelConversion() {
        state.conversionController?.abort(new DOMException('취소했어요', 'AbortError'));
    }
    $('cancel').addEventListener('click', cancelConversion);
    $('convert').addEventListener('click', convert);

    async function convert() {
        if (!state.loaded || state.converting || !state.active || document.hidden) return;
        const still = media.still;
        const start = still ? 0 : Math.max(0, +$('start').value);
        const end = still ? 0 : Math.min(media.duration, +$('end').value);
        if (!still && !(end > start)) return showError('끝 시간이 시작 시간보다 커야 해요');
        showError('');
        state.converting = true;
        const controller = new AbortController();
        state.conversionController = controller;
        const signal = controller.signal;
        const source = state.sourceController;
        stopPreview();
        if (state.cropEditing) {
            state.cropEditing = false;
            cropUI();
        }
        media.pause();
        $('convert').disabled = true;
        show($('progWrap'), true);
        let gifStreams = [];

        try {
            await ensureFont();
            signal.throwIfAborted();
            const { w, h } = outSize();
            // 콤보콘은 조각마다 따로 인코딩한다(같은 장면·같은 시간이라 나란히 두면 맞물려 움직인다)
            const parts = comboParts();
            const pw = w / parts;
            const fps = +$('fps').value;
            const gif = isGif();
            const quality = clamp(+$('quality').value || 95, 10, gif ? 100 : 99);
            // 브라우저는 품질 1.0을 무손실(VP8L)로 인코딩함
            const q = $('lossless').checked ? 1 : quality / 100;
            const loop = +$('loop').value;
            // 콤보는 원본 프레임 길이에 맞춰 뽑으니 다 잴 때까지 기다린다(잠깐 재생해 재서 길어야 1.5초쯤)
            if (parts > 1 && media.kind === 'video') await media.frameDurReady;
            signal.throwIfAborted();
            const plan = framePlan(start, end, fps);
            const n = plan.length;
            const opts = readOpts();
            const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
            // WebP 손실 압축은 바뀐 곳만 인코딩한다(changedRect)
            const rects = !gif && q < 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: gif || rects });
            // 둥근 모서리·투명 여백·투명색이나 투명한 원본이면 투명한 곳이 생긴다
            const alpha = opts.radius > 0 || opts.clear || !!opts.key || media.alpha;
            // WebP 손실 압축은 투명한 곳이 검게 번져서, 알파는 깎은 그림에서, 색은 채운 그림에서
            // 따로 인코딩해 한 프레임으로 합친다(WebP는 ALPH와 VP8을 따로 담는다). 무손실은 번지지 않는다.
            const splitAlpha = !gif && q < 1 && alpha;
            const colorCanvas = splitAlpha
                ? Object.assign(document.createElement('canvas'), { width: w, height: h })
                : null;
            const colorCtx = colorCanvas && colorCanvas.getContext('2d');
            if (pv.width !== w || pv.height !== h) {
                pv.width = w;
                pv.height = h;
            }

            const gifTimes = gif ? gifTimeline(plan) : null;
            if (gif)
                gifStreams = Array.from({ length: parts }, () =>
                    createGifStream(pw, h, { alpha, quality, keep: parts > 1 }, signal)
                );
            // 조각 캔버스(한 조각이면 그린 캔버스 그대로)
            const pieceCanvas = () => Object.assign(document.createElement('canvas'), { width: pw, height: h });
            const pieces =
                parts === 1
                    ? [{ c: canvas, color: colorCanvas }]
                    : Array.from({ length: parts }, () => ({
                          c: pieceCanvas(),
                          color: colorCanvas && pieceCanvas(),
                      }));
            const cut = (src, dst, p) => {
                if (src === dst) return dst;
                const dctx = dst.getContext('2d');
                dctx.clearRect(0, 0, pw, h);
                dctx.drawImage(src, p * pw, 0, pw, h, 0, 0, pw, h);
                return dst;
            };
            // WebP 손실 압축: 장면마다 바뀐 곳(사각형)만 인코딩해 그 자리를 덮어쓴다. 장면 전체를 매번 다시 압축하면
            // 가만있는 배경도 압축 잡음이 장면마다 달라져 끓듯이 일렁인다. 픽셀이 마지막으로 보낸 값(refs)에서
            // RECT_TOL보다 더 바뀌면 바뀐 것으로 본다(조금씩 바뀌어 쌓여도 넘으면 보낸다). 조각마다 따로 센다.
            // WebP 장면 위치는 짝수로만 적을 수 있어 왼쪽·위를 짝수로 내린다. 안 바뀌었으면 null
            const RECT_TOL = 2;
            const refs = pieces.map(() => null);
            const changedRect = p => {
                const cur = ctx.getImageData(p * pw, 0, pw, h).data;
                const ref = refs[p];
                if (!ref) {
                    refs[p] = cur;
                    return { x: 0, y: 0, w: pw, h };
                }
                let x0 = pw,
                    y0 = h,
                    x1 = -1,
                    y1 = -1;
                for (let y = 0, o = 0; y < h; y++)
                    for (let x = 0; x < pw; x++, o += 4)
                        if (
                            Math.abs(cur[o] - ref[o]) > RECT_TOL ||
                            Math.abs(cur[o + 1] - ref[o + 1]) > RECT_TOL ||
                            Math.abs(cur[o + 2] - ref[o + 2]) > RECT_TOL ||
                            Math.abs(cur[o + 3] - ref[o + 3]) > RECT_TOL
                        ) {
                            if (x < x0) x0 = x;
                            if (x > x1) x1 = x;
                            if (y < y0) y0 = y;
                            y1 = y;
                        }
                if (x1 < 0) return null;
                x0 &= ~1;
                y0 &= ~1;
                const r = { x: x0, y: y0, w: x1 + 1 - x0, h: y1 + 1 - y0 };
                for (let y = r.y; y < r.y + r.h; y++) {
                    const o = (y * pw + r.x) * 4;
                    ref.set(cur.subarray(o, o + r.w * 4), o);
                }
                return r;
            };
            const crop = (src, p, r) => {
                const c = Object.assign(document.createElement('canvas'), { width: r.w, height: r.h });
                c.getContext('2d').drawImage(src, p * pw + r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
                return c;
            };
            // 한 조각만 안 바뀌었을 때 자리를 채울 투명한 작은 장면(겹쳐 그려 아무것도 바꾸지 않는다). 조각들이
            // 같은 장면 수·간격을 가져야 나란히 맞물린다
            let blankP = null;
            const blank = () =>
                (blankP ||= (async () => {
                    const c = Object.assign(document.createElement('canvas'), {
                        width: Math.min(2, pw),
                        height: Math.min(2, h),
                    });
                    const data = await webpBytes(new Promise(r => c.toBlob(r, 'image/webp', 1)));
                    return { ...extractImageChunks(data), rect: { x: 0, y: 0, w: c.width, h: c.height }, blend: true };
                })());
            const frames = pieces.map(() => []);
            const prevData = pieces.map(() => null),
                prevColor = pieces.map(() => null);
            const webpBytes = async blobP => {
                const blob = await blobP;
                if (blob?.type !== 'image/webp')
                    throw new Error(
                        '이 브라우저는 WebP 인코딩을 지원하지 않아요. 크롬, 엣지 또는 파이어폭스를 사용해주세요'
                    );
                return new Uint8Array(await blob.arrayBuffer());
            };
            const finish = async ({ blobP, list, duration }) => {
                if (gif) return blobP;
                const items = [];
                for (const { blobP: dataP, colorP, rect } of list)
                    items.push(
                        rect === null
                            ? null
                            : { data: await webpBytes(dataP), colorData: colorP ? await webpBytes(colorP) : null, rect }
                    );
                const filler = items.includes(null) ? await blank() : null;
                signal.throwIfAborted();
                // 앞 장면과 같으면 그 장면 시간을 늘린다. 콤보콘은 모든 조각이 같을 때만(조각들이 같은 장면 수·간격을 갖게).
                // 바뀐 곳만 쓸 때는 모든 조각이 안 바뀌었을 때
                const same = items.every((it, p) =>
                    rects
                        ? !it && frames[p].length
                        : prevData[p] &&
                          bytesEqual(prevData[p], it.data) &&
                          (!it.colorData || bytesEqual(prevColor[p], it.colorData))
                );
                items.forEach((it, p) => {
                    const fr = frames[p];
                    if (same) fr[fr.length - 1].duration += duration;
                    else if (!it) fr.push({ ...filler, duration });
                    else
                        fr.push({
                            ...mergeAlphaColor(extractImageChunks(it.data), it.colorData),
                            rect: it.rect,
                            duration,
                        });
                    if (it) {
                        prevData[p] = it.data;
                        prevColor[p] = it.colorData;
                    }
                });
            };
            // i번째 프레임을 그려 인코딩을 건다. toBlob은 부른 때의 그림을 복사하므로 기다리지 않고
            // MAX_ENCODING장까지 동시에 인코딩하고, 넘으면 줄 때까지(drain) 기다린다.
            const results = new Array(n);
            const wake = [];
            let encoding = 0,
                drawn = 0;
            // GIF: 그림을 바로 복사해 두고 그린 순서(= 장면 순서)대로 넣는다. 넣기는 gifski가 앞 장면을 줄일 때까지
            // 기다릴 수 있어서, 그동안 인코딩 수가 차면 재생을 멈춘다
            let gifChain = Promise.resolve();
            const gifFrame = (c, i) => {
                if (!gifTimes[i]) return gifChain;
                const cctx = c.getContext('2d');
                const rgbas = gifStreams.map((_, p) => cctx.getImageData(p * pw, 0, pw, h).data);
                return (gifChain = gifChain.then(() => {
                    signal.throwIfAborted();
                    return Promise.all(gifStreams.map((st, p) => st.add(rgbas[p], gifTimes[i])));
                }));
            };
            const encode = (c, i) => {
                encoding++;
                return (gif ? gifFrame(c, i) : new Promise(r => c.toBlob(r, 'image/webp', q))).finally(() => {
                    encoding--;
                    wake.splice(0).forEach(r => r());
                });
            };
            const drain = async () => {
                while (encoding > MAX_ENCODING) await new Promise(r => wake.push(r));
            };
            const render = (i, src) => {
                const { t, duration } = plan[i];
                drawFrame(ctx, w, h, t, opts, true, src);
                if (colorCtx) drawFrame(colorCtx, w, h, t, opts, false, src);
                pctx.drawImage(canvas, 0, 0);
                results[i] = gif
                    ? { blobP: encode(canvas, i), duration }
                    : {
                          list: pieces.map((pc, p) => {
                              if (!rects)
                                  return {
                                      blobP: encode(cut(canvas, pc.c, p), i),
                                      colorP: colorCanvas && encode(cut(colorCanvas, pc.color, p), i),
                                  };
                              const rect = changedRect(p);
                              if (!rect) return { rect };
                              return {
                                  rect,
                                  blobP: encode(crop(canvas, p, rect), i),
                                  colorP: colorCanvas && encode(crop(colorCanvas, p, rect), i),
                              };
                          }),
                          duration,
                      };
                $('prog').value = ++drawn / n;
                $('progLabel').textContent = `프레임 ${drawn} / ${n}`;
            };
            // 영상은 재생하며 뽑고(captureByPlaying), 놓친 프레임과 움짤·사진은 그 시각으로 옮겨서 뽑는다.
            // GIF는 장면 순서대로 묶어 줄여서, 놓치면 거기서 멈추고 그 프레임만 옮겨 뽑은 뒤 다음부터 다시 재생한다
            let seekList = plan.map((_, i) => i);
            if (media.kind === 'video' && !still && video.requestVideoFrameCallback && window.VideoFrame) {
                const play = gif ? { rate: 1 } : null;
                while (seekList.length) {
                    await media.seek(plan[seekList[0]].t, signal);
                    signal.throwIfAborted();
                    const list = seekList;
                    const missed = await captureByPlaying(
                        list.map(i => plan[i].t),
                        (p, src) => render(list[p], src),
                        () => encoding > MAX_ENCODING,
                        drain,
                        signal,
                        play
                    );
                    seekList = missed.map(p => list[p]);
                    if (!gif || !seekList.length) break;
                    await media.seek(plan[seekList[0]].t, signal);
                    signal.throwIfAborted();
                    render(seekList.shift());
                    await drain();
                }
            }
            for (const i of seekList) {
                signal.throwIfAborted();
                await media.seek(plan[i].t, signal);
                signal.throwIfAborted();
                render(i);
                await drain();
            }
            for (let i = 0; i < n; i++) await finish(results[i]);
            signal.throwIfAborted();

            $('progLabel').textContent = gif ? 'GIF 마무리하는 중' : '파일 만드는 중';
            if (gif) $('prog').removeAttribute('value');
            const outs = gif
                ? (await Promise.all(gifStreams.map(st => st.finish()))).map(chunks =>
                      joinGifs(chunks, pw, h, still ? 1 : loop)
                  )
                : frames.map(fr => (still ? buildStillWebP(fr[0], pw, h) : buildAnimatedWebP(fr, pw, h, loop)));
            const ext = gif ? 'gif' : 'webp';
            // 콤보콘 조각은 용량을 가장 큰 조각에 맞춘다(같이 받아져야 같이 움직인다). 화질은 그대로, 보는 프로그램이
            // 건너뛰는 빈 칸(GIF 주석, WebP 모르는 청크)만 붙인다
            const biggest = Math.max(...outs.map(b => b.length));
            const sized = parts > 1 ? outs.map(b => padTo(b, biggest, gif)) : outs;
            const blobs = sized.map(bytes => new Blob([bytes], { type: gif ? 'image/gif' : 'image/webp' }));
            showResult(
                blobs,
                parts === 1
                    ? [`${state.fileName}_${w}x${h}.${ext}`]
                    : blobs.map((_, p) => `${state.fileName}_combo${p + 1}of${parts}.${ext}`)
            );
            const qualityText = gif ? `GIF 품질 ${quality}` : q === 1 ? '무손실' : '품질 ' + quality;
            const total = blobs.reduce((a, b) => a + b.size, 0);
            $('resultInfo').textContent =
                `${parts > 1 ? `콤보 ${parts}칸 (${pw}×${h} × ${parts}) · ` : `${w}×${h} · `}${still ? '사진' : `${n}프레임 · ${rateLabel()}`} · ${qualityText} · ${formatBytes(total)}`;
            show($('result'), true);
            $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            if (source === state.sourceController) showError(err.message || String(err));
        } finally {
            gifStreams.forEach(st => st.close());
            state.conversionController = null;
            state.converting = false;
            $('convert').disabled = !state.loaded;
            show($('progWrap'), false);
            $('prog').value = 0;
            requestDraw();
        }
    }

    // ---------- 결과 ----------
    // 좁은 화면(한 줄 배치)에서는 결과를 설정 아래로 옮긴다(설정을 고친 뒤 만들기 → 바로 아래 결과). 넓으면 미리보기 아래
    const narrow = window.matchMedia('(max-width: 900px)');
    const resultHome = $('result').parentElement;
    const placeResult = () => {
        if (narrow.matches) document.querySelector('main').append($('result'));
        else resultHome.append($('result'));
    };
    narrow.addEventListener('change', placeResult);
    placeResult();
    function clearResult() {
        state.resultURLs.forEach(u => URL.revokeObjectURL(u));
        state.resultURLs = [];
        $('resultImg').removeAttribute('src');
        $('download').removeAttribute('href');
        $('resultParts').replaceChildren();
        $('partLinks').replaceChildren();
    }
    // 한 장이면 그림과 다운로드 하나, 콤보콘이면 조각을 나란히(붙여 보이게) 두고 조각마다 다운로드 + 모두 받기
    function showResult(blobs, names) {
        clearResult();
        state.resultURLs = blobs.map(b => URL.createObjectURL(b));
        const combo = blobs.length > 1;
        show($('resultImg'), !combo);
        show($('download'), !combo);
        show($('resultParts'), combo);
        show($('partLinks'), combo);
        if (!combo) {
            $('resultImg').src = $('download').href = state.resultURLs[0];
            $('download').download = names[0];
            return;
        }
        const links = state.resultURLs.map((url, p) => {
            $('resultParts').append(Object.assign(document.createElement('img'), { src: url, alt: `${p + 1}번 조각` }));
            return Object.assign(document.createElement('a'), {
                className: 'dl sub',
                href: url,
                download: names[p],
                textContent: `${p + 1}번`,
            });
        });
        // 브라우저는 한 번 누를 때 파일 하나만 받게 해서(크롬은 두 번째부터 막고, 폰은 하나만) 조각을 묶은 ZIP 하나로 받는다.
        // 결과가 나올 때 미리 묶어 두고 보통 다운로드 링크로 둔다(누른 뒤에 만들면 폰 브라우저가 받기를 막을 수 있다)
        const all = Object.assign(document.createElement('a'), {
            className: 'dl',
            download: names[0].replace(/_combo1of\d+\.\w+$/, '_combo.zip'),
            textContent: '모두 받기',
        });
        const urls = state.resultURLs;
        zipFiles(blobs.map((b, p) => new File([b], names[p], { type: b.type }))).then(zip => {
            if (state.resultURLs !== urls) return; // 그새 새 결과가 나옴
            all.href = URL.createObjectURL(zip);
            urls.push(all.href);
        });
        $('partLinks').append(...links, all);
    }

    // 압축하지 않는 ZIP(GIF·WebP는 이미 압축돼 있다). 파일 이름은 UTF-8
    const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc32 = u8 => {
        let c = 0xffffffff;
        for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    async function zipFiles(files) {
        const now = new Date();
        const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
        const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        const enc = new TextEncoder();
        const parts = [],
            dir = [];
        let offset = 0;
        for (const f of files) {
            const data = new Uint8Array(await f.arrayBuffer());
            const name = enc.encode(f.name);
            const crc = crc32(data);
            const head = (sig, central) => {
                const b = new Uint8Array((central ? 46 : 30) + name.length);
                const dv = new DataView(b.buffer);
                let o = 0;
                const u16 = v => (dv.setUint16(o, v, true), (o += 2));
                const u32 = v => (dv.setUint32(o, v, true), (o += 4));
                u32(sig);
                if (central) u16(20); // 만든 버전
                u16(20); // 필요한 버전
                u16(0x0800); // 이름이 UTF-8
                u16(0); // 압축 안 함
                u16(time);
                u16(date);
                u32(crc);
                u32(data.length);
                u32(data.length);
                u16(name.length);
                u16(0); // 추가 칸
                if (central) {
                    u16(0); // 설명
                    u16(0); // 디스크
                    u16(0); // 내부 속성
                    u32(0); // 외부 속성
                    u32(offset);
                }
                b.set(name, o);
                return b;
            };
            const local = head(0x04034b50, false);
            parts.push(local, data);
            dir.push(head(0x02014b50, true));
            offset += local.length + data.length;
        }
        const dirSize = dir.reduce((n, b) => n + b.length, 0);
        const end = new Uint8Array(22);
        const dv = new DataView(end.buffer);
        dv.setUint32(0, 0x06054b50, true);
        dv.setUint16(8, files.length, true);
        dv.setUint16(10, files.length, true);
        dv.setUint32(12, dirSize, true);
        dv.setUint32(16, offset, true);
        return new Blob([...parts, ...dir, end], { type: 'application/zip' });
    }

    // ---------- GIF 조립 ----------
    const DITHER_KEEP = 0.8;
    const DITHER_MAX = 24;
    // 품질(10~99)을 "앞 장면 색을 그대로 둬도 되는 차이"(RGB 거리)로 바꾼다. 95면 5, 80이면 20
    const gifTolerance = quality => 100 - quality;

    // 장면마다 보일 시간(ms, 1/100초 단위). 앞에서부터 누적해 반올림하고, 0.02초가 안 되는 장면은 빼서(0) 앞 장면이
    // 그 시간을 맡는다(브라우저는 0.02초 미만 장면을 0.1초로 늘려 보여 준다)
    function gifTimeline(plan) {
        const times = plan.map(() => 0);
        let elapsed = 0,
            shownAt = 0,
            kept = -1;
        plan.forEach((f, i) => {
            const at = Math.round(elapsed / 10);
            elapsed += f.duration;
            if (kept >= 0 && at - shownAt < 2) return;
            if (kept >= 0) times[kept] = (at - shownAt) * 10;
            kept = i;
            shownAt = at;
        });
        times[kept] = Math.max(2, Math.round(elapsed / 10) - shownAt) * 10;
        return times;
    }
    // 장면을 순서대로 받아(add) gifski 워커에 한 장씩 넘겨 GIF 하나로 만든다. 워커는 장면을 다 모으지 않고 들어오는
    // 대로 줄여서 영상 전체가 한 흐름으로 이어진다(나눠 줄이면 나눈 곳마다 색이 달라져 출렁인다). 넘긴 장면이
    // GIF_INFLIGHT장 쌓이면 add가 기다려서 메모리엔 몇 장만 남는다. gifski를 못 쓰면(wasm을 못 받음) 기본 방식
    // (createGifWriter)으로 만든다. finish: GIF 목록(joinGifs로 반복 횟수를 붙인다)
    const GIF_INFLIGHT = 3;
    // keep: 안 바뀐 장면도 합치지 않고 다 쓴다(콤보콘 조각들이 같은 장면 수·같은 간격을 갖게)
    function createGifStream(w, h, { alpha, quality, keep = false }, signal) {
        const worker = new Worker('gifski-worker.js');
        const replies = new Map();
        const pending = [];
        let nextId = 0,
            fallback = null,
            closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            worker.terminate();
            signal.removeEventListener('abort', close);
            replies.forEach(r => r({ error: '취소' }));
        };
        signal.addEventListener('abort', close, { once: true });
        worker.onmessage = ({ data }) => {
            replies.get(data.id)?.(data);
            replies.delete(data.id);
        };
        worker.onerror = e => {
            e.preventDefault();
            replies.forEach(r => r({ error: e.message || 'gifski 오류' }));
            replies.clear();
        };
        const send = (msg, transfer = []) =>
            new Promise(resolve => {
                if (closed) return resolve({ error: '취소' });
                const id = nextId++;
                replies.set(id, resolve);
                worker.postMessage({ id, ...msg }, transfer);
            });
        const check = res => {
            signal.throwIfAborted();
            if (res.error) throw new Error('GIF를 만들지 못했어요. 크기·초당 장수·구간을 줄여 다시 해 보세요');
            return res;
        };
        const started = send({ type: 'start', w, h, quality, keep }).then(res => {
            if (res.error) fallback = createGifWriter(w, h, { alpha, tolerance: gifTolerance(quality), keep });
        });
        return {
            // rgba: 장면 그림(넘겨주고 다시 쓰지 않는다), time: 보일 시간(ms, gifTimeline)
            async add(rgba, time) {
                await started;
                signal.throwIfAborted();
                if (fallback) return fallback.add(rgba, time);
                pending.push(send({ type: 'add', pixels: rgba, time }, [rgba.buffer]));
                if (pending.length >= GIF_INFLIGHT) check(await pending.shift());
            },
            async finish() {
                await started;
                if (fallback) {
                    close();
                    return [fallback.finish()];
                }
                for (const job of pending.splice(0)) check(await job);
                const { gif } = check(await send({ type: 'finish' }));
                close();
                return [gif];
            },
            close,
        };
    }

    // GIF 목록을 하나로 잇는다: 머리(크기, 전체 색표 없음)와 반복 블록(plays: 재생 횟수, 0이면 무한, 1이면 없음)을 새로
    // 쓰고, 각 GIF의 장면(확장 블록 + 이미지)을 차례로 옮긴다. 전체 색표를 쓰던 장면엔 그 색표를 제 색표로 붙인다.
    // 각 GIF는 빈 화면에서 시작하므로 앞 GIF 끝 화면 위에 그려도 된다(gifski·기본 방식 모두 반복 재생을 위해
    // 투명한 곳이 있으면 마지막 장면에서 화면을 지운다)
    function joinGifs(parts, w, h, plays) {
        const out = [Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0)];
        if (plays !== 1) {
            const n = plays ? plays - 1 : 0;
            out.push(
                Uint8Array.of(
                    0x21,
                    0xff,
                    0x0b,
                    ...[...'NETSCAPE2.0'].map(c => c.charCodeAt(0)),
                    3,
                    1,
                    n & 255,
                    n >> 8,
                    0
                )
            );
        }
        const table = flags => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
        for (const gif of parts) {
            const flags = gif[10];
            const global = gif.subarray(13, 13 + table(flags));
            let o = 13 + global.length;
            const blocks = () => {
                while (gif[o]) o += gif[o] + 1;
                o++;
            };
            while (gif[o] !== 0x3b) {
                const at = o;
                if (gif[o] === 0x21) {
                    const label = gif[o + 1];
                    o += 2;
                    blocks();
                    // 반복(앱 확장)·주석은 빼고 장면 확장(시간·투명)만 옮긴다
                    if (label === 0xf9) out.push(gif.subarray(at, o));
                } else if (gif[o] === 0x2c) {
                    const local = gif[o + 9];
                    if (local & 0x80) {
                        o += 10 + table(local);
                        out.push(gif.subarray(at, o));
                    } else {
                        const desc = gif.slice(o, o + 10);
                        desc[9] = (local & 0x40) | 0x80 | (flags & 7);
                        out.push(desc, global);
                        o += 10;
                    }
                    const data = o;
                    o++;
                    blocks();
                    out.push(gif.subarray(data, o));
                } else throw new Error('GIF를 잇지 못했어요');
            }
        }
        out.push(Uint8Array.of(0x3b));
        const bytes = new Uint8Array(out.reduce((n, b) => n + b.length, 0));
        out.reduce((at, b) => (bytes.set(b, at), at + b.length), 0);
        return bytes;
    }

    // 장면을 순서대로 받아(add) GIF를 만든다(finish). 장면마다 256색 이하로 줄이는데, 색표는 이번에 새로 그릴 점만 보고
    // 만들고, Floyd–Steinberg로 남은 오차를 이웃 점에 나눠 색 띠를 없앤다(줄마다 방향을 바꿔 결이 덜 생긴다).
    // 투명한 곳이 없으면 앞 장면 위에 덧그린다: 이미 보이는 색이 원본과 tolerance 안이거나 새로 고를 색만큼 가까운 점은
    // 투명으로 둬 앞 장면이 비치게 하고, 바뀐 영역만 잘라 저장한다. 색표를 바뀐 점에만 쓰니 화질도 좋아진다.
    // 투명한 곳이 있으면 그리로 앞 장면이 비치지 않게 장면마다 지우고 통째로 그린다(255색 + 투명 한 칸).
    // 바뀐 곳이 없는 장면은 앞 장면 시간에 더한다. 반복 블록은 쓰지 않는다(joinGifs가 쓴다).
    function createGifWriter(w, h, { alpha, tolerance, keep = false }) {
        const encoder = gifenc.GIFEncoder();
        const overlay = !alpha;
        const shown = overlay ? new Float32Array(w * h * 3) : null; // 덧그릴 때 지금 화면에 보이는 색
        const state = new Uint8Array(w * h); // 0: 새로 그림, 1: 앞 장면 그대로, 2: 투명
        const sample = new Uint8Array(w * h * 4);
        const tol2 = tolerance * tolerance;
        let pending = null; // 마지막 장면은 뒤 장면이 같으면 시간이 늘어나서, 다음 장면이 올 때 쓴다

        const write = (f, delay) => {
            const start = encoder.bytesView().length;
            encoder.writeFrame(f.index, f.w, f.h, {
                palette: f.palette,
                delay,
                repeat: -1,
                transparent: f.clear >= 0,
                transparentIndex: f.clear,
                dispose: overlay ? 1 : 2,
            });
            if (!f.x && !f.y) return;
            // gifenc는 위치를 받지 않아, 확장 블록(8바이트) 뒤 이미지 설명자에 직접 쓴다
            const v = encoder.bytesView(),
                d = start + 8;
            if (v[d] !== 0x2c) throw new Error('GIF 장면 위치를 쓰지 못했어요');
            v.set([f.x & 255, f.x >> 8, f.y & 255, f.y >> 8], d + 1);
        };

        function paint(rgba) {
            const first = !pending;
            let n = 0,
                x0 = w,
                y0 = h,
                x1 = -1,
                y1 = -1;
            for (let p = 0, o = 0; p < w * h; p++, o += 4) {
                if (alpha && rgba[o + 3] < 128) {
                    state[p] = 2;
                    continue;
                }
                if (overlay && !first) {
                    const q = p * 3;
                    const d =
                        (rgba[o] - shown[q]) ** 2 +
                        (rgba[o + 1] - shown[q + 1]) ** 2 +
                        (rgba[o + 2] - shown[q + 2]) ** 2;
                    if (d <= tol2) {
                        state[p] = 1;
                        continue;
                    }
                }
                state[p] = 0;
                sample[n * 4] = rgba[o];
                sample[n * 4 + 1] = rgba[o + 1];
                sample[n * 4 + 2] = rgba[o + 2];
                sample[n * 4 + 3] = 255;
                n++;
                const x = p % w,
                    y = (p - x) / w;
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
            }
            if (overlay && !first && !n) return null;
            if (!overlay || first) [x0, y0, x1, y1] = [0, 0, w - 1, h - 1];
            const reserve = alpha || !first; // 투명 한 칸
            const palette = n ? gifenc.quantize(sample.subarray(0, n * 4), reserve ? 255 : 256) : [[0, 0, 0]];
            const colors = palette.length;
            const clear = reserve ? palette.push([0, 0, 0]) - 1 : -1;
            // 가장 가까운 색 번호. 같은 색(RGB 565)은 한 번만 찾는다
            const cache = new Int16Array(65536).fill(-1);
            const nearest = (r, g, b) => {
                const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
                if (cache[key] >= 0) return cache[key];
                let best = 0,
                    bestD = Infinity;
                for (let i = 0; i < colors; i++) {
                    const c = palette[i],
                        d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
                    if (d < bestD) [best, bestD] = [i, d];
                }
                return (cache[key] = best);
            };
            const cw = x1 - x0 + 1,
                ch = y1 - y0 + 1;
            const index = new Uint8Array(cw * ch);
            // 오차 줄(양 끝에 한 칸씩 여유): 지금 줄과 다음 줄
            let cur = new Float32Array((cw + 2) * 3),
                next = new Float32Array((cw + 2) * 3);
            const to8 = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
            // 오차를 다 넘기면 쌓인 오차 때문에 엉뚱한 색 점이 튄다. 조금 덜 넘기고(DITHER_KEEP) 쌓인 양도 막는다(DITHER_MAX)
            const carry = v => (v > DITHER_MAX ? DITHER_MAX : v < -DITHER_MAX ? -DITHER_MAX : v);
            for (let yy = 0; yy < ch; yy++) {
                const dir = yy & 1 ? -1 : 1;
                for (let k = 0; k < cw; k++) {
                    const xx = dir > 0 ? k : cw - 1 - k;
                    const p = (y0 + yy) * w + x0 + xx,
                        o = p * 4,
                        q = p * 3,
                        e = (xx + 1) * 3,
                        at = yy * cw + xx;
                    if (state[p]) {
                        index[at] = clear;
                        continue;
                    }
                    const r = to8(rgba[o] + carry(cur[e])),
                        g = to8(rgba[o + 1] + carry(cur[e + 1])),
                        b = to8(rgba[o + 2] + carry(cur[e + 2]));
                    let i = nearest(r, g, b),
                        c = palette[i];
                    // 이미 보이는 색이 새로 고른 색만큼 가까우면 그대로 둔다
                    if (overlay && !first) {
                        const keep = (r - shown[q]) ** 2 + (g - shown[q + 1]) ** 2 + (b - shown[q + 2]) ** 2;
                        if (keep <= (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2) {
                            i = clear;
                            c = [shown[q], shown[q + 1], shown[q + 2]];
                        }
                    }
                    index[at] = i;
                    if (overlay) [shown[q], shown[q + 1], shown[q + 2]] = c;
                    const rgb = [r, g, b];
                    for (let j = 0; j < 3; j++) {
                        const err = (rgb[j] - c[j]) * DITHER_KEEP;
                        cur[e + dir * 3 + j] += (err * 7) / 16;
                        next[e - dir * 3 + j] += (err * 3) / 16;
                        next[e + j] += (err * 5) / 16;
                        next[e + dir * 3 + j] += err / 16;
                    }
                }
                [cur, next] = [next, cur];
                next.fill(0);
            }
            return { index, palette, clear, x: x0, y: y0, w: cw, h: ch };
        }

        return {
            // rgba: 장면 그림, time: 보일 시간(ms, gifTimeline)
            add(rgba, time) {
                // keep이면 안 바뀐 장면도 1×1 투명 장면으로 남긴다(합치지 않는다)
                const frame =
                    paint(rgba) ??
                    (keep
                        ? {
                              index: Uint8Array.of(0),
                              palette: [
                                  [0, 0, 0],
                                  [0, 0, 0],
                              ],
                              clear: 0,
                              x: 0,
                              y: 0,
                              w: 1,
                              h: 1,
                          }
                        : null);
                const same =
                    !keep &&
                    pending &&
                    (frame
                        ? !overlay &&
                          bytesEqual(pending.frame.index, frame.index) &&
                          samePalette(pending.frame.palette, frame.palette)
                        : true);
                if (same) {
                    pending.time += time;
                    return;
                }
                if (pending) write(pending.frame, pending.time);
                pending = { frame, time };
            },
            finish() {
                write(pending.frame, pending.time);
                encoder.finish();
                return encoder.bytes();
            },
        };
    }

    function samePalette(a, b) {
        return a.length === b.length && a.every((c, i) => c.every((v, j) => v === b[i][j]));
    }

    // ---------- WebP 조립 ----------
    // 정지 WebP에서 이미지 청크(ALPH/VP8/VP8L)만 헤더 포함으로 잘라냄 (패딩은 쓸 때 붙임)
    function extractImageChunks(u8) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const tag = o => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
        if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('WebP 프레임 형식이 올바르지 않아요');
        const chunks = [];
        let alpha = false;
        for (let o = 12; o + 8 <= u8.length;) {
            const id = tag(o),
                size = dv.getUint32(o + 4, true);
            if (id === 'ALPH' || id === 'VP8 ' || id === 'VP8L') {
                chunks.push(u8.subarray(o, o + 8 + size));
                alpha ||= id !== 'VP8 ';
            }
            o += 8 + size + (size & 1);
        }
        return { chunks, alpha };
    }

    // 색 쪽은 불투명이라 VP8 하나뿐이다. 어느 한쪽이 예상과 다르면(예: 무손실 VP8L) 원래 프레임을 쓴다.
    function mergeAlphaColor(frame, colorData) {
        if (!colorData) return frame;
        const tagOf = c => String.fromCharCode(c[0], c[1], c[2], c[3]);
        const alpha = frame.chunks.filter(c => tagOf(c) === 'ALPH');
        const color = extractImageChunks(colorData).chunks.filter(c => tagOf(c) === 'VP8 ');
        if (alpha.length !== 1 || color.length !== 1) return frame;
        return { chunks: [alpha[0], color[0]], alpha: true };
    }

    // 청크를 앞에서부터 차례로 쓴다(리틀 엔디언). 청크 길이가 홀수면 뒤에 0 한 바이트를 채운다.
    const padded = c => c.length + (c.length & 1);
    const imageSize = chunks => chunks.reduce((a, c) => a + padded(c), 0);
    // RIFF/WEBP 머리와 VP8X(플래그 · 캔버스 크기)까지 30바이트를 쓴 writer를 돌려준다
    function startWebP(total, flags, w, h) {
        const out = new Uint8Array(total);
        const dv = new DataView(out.buffer);
        let o = 0;
        const b = {
            out,
            fourcc: s => {
                for (let k = 0; k < 4; k++) out[o++] = s.charCodeAt(k);
            },
            u8: v => {
                out[o++] = v;
            },
            u24: v => {
                out[o++] = v & 255;
                out[o++] = (v >> 8) & 255;
                out[o++] = (v >> 16) & 255;
            },
            u32: v => {
                dv.setUint32(o, v, true);
                o += 4;
            },
            skip: n => {
                o += n;
            },
            chunks: list => {
                for (const c of list) {
                    out.set(c, o);
                    o += padded(c);
                }
            },
        };
        b.fourcc('RIFF');
        b.u32(total - 8);
        b.fourcc('WEBP');
        b.fourcc('VP8X');
        b.u32(10);
        b.u8(flags);
        b.skip(3);
        b.u24(w - 1);
        b.u24(h - 1);
        return b;
    }

    // 구조: RIFF/WEBP → VP8X(애니메이션 플래그) → ANIM(반복) → 프레임마다 ANMF(위치·크기·시간 + 이미지 청크)
    function buildAnimatedWebP(frames, w, h, loopCount) {
        const anmfSize = f => 8 + 16 + imageSize(f.chunks);
        const total = 30 + 14 + frames.reduce((a, f) => a + anmfSize(f), 0);
        const b = startWebP(total, 0x02 | (frames.some(f => f.alpha) ? 0x10 : 0), w, h);
        b.fourcc('ANIM');
        b.u32(6);
        b.skip(4); // 배경색
        b.u8(loopCount & 255);
        b.u8(loopCount >> 8);
        for (const f of frames) {
            // rect: 이 장면이 덮을 곳(위치는 짝수, 파일에는 반으로 적는다). 없으면 전체
            const r = f.rect || { x: 0, y: 0, w, h };
            b.fourcc('ANMF');
            b.u32(anmfSize(f) - 8);
            b.u24(r.x / 2);
            b.u24(r.y / 2);
            b.u24(r.w - 1);
            b.u24(r.h - 1);
            b.u24(Math.min(0xffffff, f.duration));
            b.u8(f.blend ? 0x00 : 0x02); // blend: 투명한 곳은 아래 장면을 남긴다. 아니면 그 자리를 그대로 바꾼다
            b.chunks(f.chunks);
        }
        return b.out;
    }

    // 정지 WebP: RIFF/WEBP → VP8X(알파 플래그) → 이미지 청크. 알파와 색을 따로 인코딩한 프레임도 담을 수 있다.
    function buildStillWebP(frame, w, h) {
        const b = startWebP(30 + imageSize(frame.chunks), frame.alpha ? 0x10 : 0, w, h);
        b.chunks(frame.chunks);
        return b.out;
    }

    // 파일을 target 바이트로 늘린다(모자라면 그대로). GIF는 끝(0x3B) 앞에 주석 확장, WebP는 끝에 'PAD ' 청크.
    // 구조상 몇 바이트(GIF 1, WebP 1·8 미만)는 못 맞출 수 있다
    function padTo(bytes, target, gif) {
        let extra = target - bytes.length;
        if (gif) {
            if (extra < 3) return bytes;
            const body = [];
            let left = extra - 3; // 머리(21 FE) 2 + 끝(00) 1
            while (left >= 2) {
                const n = Math.min(255, left - 1);
                body.push(n, ...new Uint8Array(n));
                left -= n + 1;
            }
            const ext = Uint8Array.from([0x21, 0xfe, ...body, 0x00]);
            const out = new Uint8Array(bytes.length - 1 + ext.length + 1);
            out.set(bytes.subarray(0, bytes.length - 1));
            out.set(ext, bytes.length - 1);
            out[out.length - 1] = 0x3b;
            return out;
        }
        if (extra < 8) return bytes;
        const n = (extra - 8) & ~1;
        const out = new Uint8Array(bytes.length + 8 + n);
        out.set(bytes);
        const dv = new DataView(out.buffer);
        [...'PAD '].forEach((c, k) => (out[bytes.length + k] = c.charCodeAt(0)));
        dv.setUint32(bytes.length + 4, n, true);
        dv.setUint32(4, out.length - 8, true);
        return out;
    }

    // ---------- 유틸 ----------
    function bytesEqual(a, b) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
    }
    const formatBytes = b =>
        b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB';
    const showError = m => {
        $('error').textContent = m;
    };

    // 새로고침 시 브라우저가 복원한 입력값에 화면 상태를 맞춤
    $('sizeMode').dispatchEvent(new Event('change'));
    loadLayer();
});
