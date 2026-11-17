/**
 * 도구 > GIF 변경기(webp-maker.html): 영상·움짤·사진에 텍스트·테두리를 얹어 GIF(기본)나 WebP로 만든다.
 * 처리는 브라우저 안에서만 한다. 사진(한 장짜리)은 정지 그림으로, 영상·움짤은 움직이는 그림으로 저장한다.
 * GIF는 gifenc.js(프레임마다 256색으로 줄임)로, WebP는 브라우저 인코더로 만든다.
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
        resultURL: null,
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
        // 설정 카드가 clip-path라 그 안에 두면 잘린다. body에 두고 색 칸 아래(모자라면 위)에 띄운다.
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
        if (state.resultURL) URL.revokeObjectURL(state.resultURL);
        state.resultURL = null;
        $('resultImg').removeAttribute('src');
        $('download').removeAttribute('href');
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
            state.srcURL = URL.createObjectURL(file);
            video.src = state.srcURL;
        }
    }

    // 큰 움짤을 통째로 풀면 메모리가 모자라므로 프레임 전체 픽셀에 상한을 둔다(RGBA 기준 약 1GB)
    const MAX_FRAME_BYTES = 1024 ** 3;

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
        const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', src: state.srcURL });
        try {
            await waitForMedia(
                v,
                ['loadeddata'],
                () => {},
                signal,
                () => v.readyState >= 2
            );
            for (let i = 0; i < THUMBS; i++) {
                await seekTo(v, times[i], signal);
                cell(v, v.videoWidth, v.videoHeight, i);
            }
        } catch {
            // 장면 띠는 꾸밈이라 실패해도 편집은 그대로 된다
        } finally {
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
        } else {
            w = h = +mode;
        }
        const fix = v => clamp(Math.round(v), 1, 16383);
        return { w: fix(w), h: fix(h) };
    }
    // 자르기 비율: 출력 크기에 맞춤 / 자유 / 정해진 비율(1:1, 16:9 …)
    function cropRatio() {
        const v = $('cropRatio').value;
        if (v === 'free') return null;
        return v === 'out' ? outRatio() : +v;
    }
    // 원본 크기 모드에선 출력이 자르기 영역을 따라가므로 고정할 비율이 없음
    function outRatio() {
        if ($('sizeMode').value === 'orig') return null;
        const { w, h } = outSize();
        return w / h;
    }

    function keepAspect(changed) {
        if ($('lockAR').checked && state.loaded) {
            const c = state.crop || { w: media.width, h: media.height };
            if (changed === 'cw') $('ch').value = Math.round((+$('cw').value * c.h) / c.w);
            else $('cw').value = Math.round((+$('ch').value * c.w) / c.h);
        }
        refitCrop();
        updateInfo();
    }
    ['cw', 'ch'].forEach(id => $(id).addEventListener('input', () => keepAspect(id)));
    $('lockAR').addEventListener('change', () => keepAspect('cw'));
    $('sizeMode').addEventListener('change', () => {
        const m = $('sizeMode').value;
        show($('customSize'), m === 'custom');
        show($('fitRow'), m !== 'orig');
        refitCrop();
        cropUI();
    });
    ['start', 'end', 'fps', 'quality'].forEach(id => $(id).addEventListener('input', updateInfo));
    ['fps', 'lossless', 'format'].forEach(id => $(id).addEventListener('change', updateInfo));

    // 움짤은 fps 대신 원본 프레임 간격을 그대로 쓴다(framePlan)
    const rateLabel = () => (media.kind === 'image' ? '원본 간격' : `${$('fps').value}fps`);

    const isGif = () => $('format').value === 'gif';
    const formatName = () => (isGif() ? 'GIF' : 'WebP');
    const qualityLabel = () => (isGif() ? '256색' : $('lossless').checked ? '무손실' : `품질 ${$('quality').value}`);

    function updateInfo() {
        const gif = isGif();
        const lossless = $('lossless').checked;
        show($('qualityRow'), !gif && !lossless);
        show($('losslessRow'), !gif);
        show($('ditherRow'), gif);
        show($('ditherHint'), gif);
        show($('qualityHint'), !gif);
        $('convertLabel').textContent = `${formatName()} 만들기`;
        $('formatHint').textContent = gif
            ? '어디서나 열리지만 256색이라 색이 많은 영상은 얼룩지고 파일이 커요. 반투명한 곳은 투명·불투명 중 하나가 돼요'
            : '화질이 좋고 파일이 작아요. 일부 사이트·앱에서는 안 열릴 수 있어요';
        $('qualityHint').textContent = lossless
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
    async function ensureFont() {
        try {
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
            sharp: clamp(+$('sharp').value || 0, 0, 2),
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
        };
    }
    const procCanvas = document.createElement('canvas');
    const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });
    // 그림(영상·움짤·사진)을 출력 크기로 줄여 그린다. 선명하게·투명색이 켜져 있으면 줄인 그림의 점을 고친 뒤 얹는다.
    // 글자·테두리는 이 뒤에 그려서 손대지 않는다.
    function drawSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, k, sharp) {
        if (!k && !sharp) return drawScaled(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh);
        const kw = Math.max(1, Math.round(dw)),
            kh = Math.max(1, Math.round(dh));
        if (procCanvas.width !== kw || procCanvas.height !== kh) {
            procCanvas.width = kw;
            procCanvas.height = kh;
        }
        procCtx.clearRect(0, 0, kw, kh);
        drawScaled(procCtx, src, sx, sy, sw, sh, 0, 0, kw, kh);
        const img = procCtx.getImageData(0, 0, kw, kh);
        if (sharp) sharpen(img, sharp);
        if (k) keyOut(img, k);
        procCtx.putImageData(img, 0, 0);
        ctx.drawImage(procCanvas, dx, dy, dw, dh);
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
    // 투명색: 고른 색과 가까운 점일수록 투명하게(경계는 조금 부드럽게)
    function keyOut(img, k) {
        const d = img.data;
        const max = 441.673; // RGB 거리 최댓값
        const lo = k.tol * max,
            soft = 0.08 * max;
        for (let i = 0; i < d.length; i += 4) {
            const dr = d[i] - k.r,
                dg = d[i + 1] - k.g,
                db = d[i + 2] - k.b;
            const dist = Math.sqrt(dr * dr + dg * dg + db * db);
            if (dist < lo + soft) d[i + 3] = Math.round(d[i + 3] * clamp((dist - lo) / soft, 0, 1));
        }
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
        if (key) ctx.clearRect(dx, dy, dw, dh);
        drawSource(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, key, o.sharp);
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
        drawFrame(pctx, w, h, media.currentTime);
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
            if (state.resultURL) URL.revokeObjectURL(state.resultURL);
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
    function refitCrop() {
        const R = state.crop && cropRatio();
        if (R) {
            state.crop = fitRatio(state.crop, R);
            cropUI();
        }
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
        // 원본 크기일 때는 '출력 크기'에 맞출 비율이 없으므로 그 버튼을 숨기고 자유로 둔다
        const orig = $('sizeMode').value === 'orig';
        show($('cropRatioOut'), !orig);
        if (orig && $('cropRatio').value === 'out') {
            $('cropRatio').value = 'free';
            syncBound();
        }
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
        await waitForMedia(
            el,
            ['seeked', 'loadeddata'],
            () => {
                el.currentTime = t;
            },
            signal,
            () => !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - t) < 0.001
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
    function captureByPlaying(times, render, busy, drain, signal) {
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
                done = false;
            // until 앞의 시각들: 이어진 프레임이면 hold로 그리고, 아니면 놓친 것으로
            const take = (until, sure) => {
                for (; p < times.length && times[p] < until; p++) {
                    if (sure && times[p] >= hold.time) render(p, hold.frame);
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
                hold.frame.close();
                hold = next;
                presented = meta.presentedFrames;
                lost = d;
                if (p >= times.length) return end();
                request = video.requestVideoFrameCallback(onFrame);
                if (busy()) {
                    clearTimeout(timer);
                    video.pause();
                    await drain();
                    if (done) return;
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

        try {
            await ensureFont();
            signal.throwIfAborted();
            const { w, h } = outSize();
            const fps = +$('fps').value;
            const gif = isGif();
            const dither = $('dither').checked;
            // 브라우저는 품질 1.0을 무손실(VP8L)로 인코딩함
            const q = $('lossless').checked ? 1 : clamp(+$('quality').value || 95, 10, 99) / 100;
            const plan = framePlan(start, end, fps);
            const n = plan.length;
            const opts = readOpts();
            const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
            const ctx = canvas.getContext('2d', { willReadFrequently: gif });
            // 둥근 모서리·투명 여백·투명색이 있으면 투명한 곳이 생긴다
            const alpha = opts.radius > 0 || opts.clear || !!opts.key;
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

            const frames = [];
            let prevData = null,
                prevColor = null;
            const webpBytes = async blobP => {
                const blob = await blobP;
                if (blob?.type !== 'image/webp')
                    throw new Error(
                        '이 브라우저는 WebP 인코딩을 지원하지 않아요. 크롬, 엣지 또는 파이어폭스를 사용해주세요'
                    );
                return new Uint8Array(await blob.arrayBuffer());
            };
            const finishGif = async ({ blobP, duration }) => {
                const frame = await blobP;
                signal.throwIfAborted();
                const last = frames[frames.length - 1];
                if (last && bytesEqual(last.index, frame.index) && samePalette(last.palette, frame.palette))
                    last.duration += duration;
                else frames.push({ ...frame, duration });
            };
            const finish = async ({ blobP, colorP, duration }) => {
                if (gif) return finishGif({ blobP, duration });
                const data = await webpBytes(blobP);
                const colorData = colorP ? await webpBytes(colorP) : null;
                signal.throwIfAborted();
                if (prevData && bytesEqual(prevData, data) && (!colorData || bytesEqual(prevColor, colorData)))
                    frames[frames.length - 1].duration += duration;
                else frames.push({ ...mergeAlphaColor(extractImageChunks(data), colorData), duration });
                prevData = data;
                prevColor = colorData;
            };
            // i번째 프레임을 그려 인코딩을 건다. toBlob은 부른 때의 그림을 복사하므로 기다리지 않고
            // MAX_ENCODING장까지 동시에 인코딩하고, 넘으면 줄 때까지(drain) 기다린다.
            const results = new Array(n);
            const wake = [];
            let encoding = 0,
                drawn = 0;
            // GIF: 그림을 바로 복사해 두고 256색으로 줄이는 일은 뒤로 미룬다(그동안 다음 프레임을 그린다)
            const gifFrame = c => {
                const rgba = c.getContext('2d').getImageData(0, 0, w, h).data;
                return new Promise(r => setTimeout(r)).then(() => quantizeGif(rgba, w, h, alpha, dither));
            };
            const encode = c => {
                encoding++;
                return (gif ? gifFrame(c) : new Promise(r => c.toBlob(r, 'image/webp', q))).finally(() => {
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
                results[i] = { blobP: encode(canvas), colorP: colorCanvas && encode(colorCanvas), duration };
                $('prog').value = ++drawn / n;
                $('progLabel').textContent = `프레임 ${drawn} / ${n}`;
            };
            // 영상은 재생하며 뽑고(captureByPlaying), 놓친 프레임과 움짤·사진은 그 시각으로 옮겨서 뽑는다
            let seekList = plan.map((_, i) => i);
            if (media.kind === 'video' && !still && video.requestVideoFrameCallback && window.VideoFrame) {
                await media.seek(plan[0].t, signal);
                signal.throwIfAborted();
                seekList = await captureByPlaying(
                    plan.map(f => f.t),
                    render,
                    () => encoding > MAX_ENCODING,
                    drain,
                    signal
                );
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

            $('progLabel').textContent = '파일 만드는 중';
            const loop = +$('loop').value;
            const bytes = gif
                ? buildGif(frames, w, h, still ? 1 : loop, alpha)
                : still
                  ? buildStillWebP(frames[0], w, h)
                  : buildAnimatedWebP(frames, w, h, loop);
            const blob = new Blob([bytes], { type: gif ? 'image/gif' : 'image/webp' });
            if (state.resultURL) URL.revokeObjectURL(state.resultURL);
            state.resultURL = URL.createObjectURL(blob);
            $('resultImg').src = $('download').href = state.resultURL;
            $('download').download = `${state.fileName}_${w}x${h}.${gif ? 'gif' : 'webp'}`;
            const quality = gif ? 'GIF 256색' : q === 1 ? '무손실' : '품질 ' + Math.round(q * 100);
            $('resultInfo').textContent =
                `${w}×${h} · ${still ? '사진' : `${n}프레임 · ${rateLabel()}`} · ${quality} · ${formatBytes(blob.size)}`;
            show($('result'), true);
            $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            if (source === state.sourceController) showError(err.message || String(err));
        } finally {
            state.conversionController = null;
            state.converting = false;
            $('convert').disabled = !state.loaded;
            show($('progWrap'), false);
            $('prog').value = 0;
            requestDraw();
        }
    }

    // ---------- GIF 조립 ----------
    const DITHER_KEEP = 0.8;
    const DITHER_MAX = 24;
    // 프레임 하나를 256색 이하로 줄인다. 색표는 불투명한 점만 보고 만들고(투명한 곳이 있으면 255색 + 투명 한 칸),
    // dither면 Floyd–Steinberg로 남은 오차를 이웃 점에 나눠 색 띠를 없앤다(줄마다 방향을 바꿔 결이 덜 생긴다).
    function quantizeGif(rgba, w, h, alpha, dither) {
        const opaque = new Uint8Array(rgba.length);
        let n = 0;
        for (let i = 0; i < rgba.length; i += 4) {
            if (alpha && rgba[i + 3] < 128) continue;
            opaque[n] = rgba[i];
            opaque[n + 1] = rgba[i + 1];
            opaque[n + 2] = rgba[i + 2];
            opaque[n + 3] = 255;
            n += 4;
        }
        const palette = n ? gifenc.quantize(opaque.subarray(0, n), alpha ? 255 : 256) : [[0, 0, 0]];
        const clear = alpha ? palette.push([0, 0, 0, 0]) - 1 : -1;
        // 가장 가까운 색 번호. 같은 색(RGB 565)은 한 번만 찾는다
        const cache = new Int16Array(65536).fill(-1);
        const colors = palette.length - (alpha ? 1 : 0);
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
        const index = new Uint8Array(w * h);
        // 오차 줄(양 끝에 한 칸씩 여유): 지금 줄과 다음 줄
        let cur = new Float32Array((w + 2) * 3),
            next = new Float32Array((w + 2) * 3);
        const to8 = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
        // 오차를 다 넘기면 쌓인 오차 때문에 엉뚱한 색 점이 튄다. 조금 덜 넘기고(DITHER_KEEP) 쌓인 양도 막는다(DITHER_MAX)
        const carry = v => (v > DITHER_MAX ? DITHER_MAX : v < -DITHER_MAX ? -DITHER_MAX : v);
        for (let y = 0; y < h; y++) {
            const dir = y & 1 ? -1 : 1;
            for (let k = 0; k < w; k++) {
                const x = dir > 0 ? k : w - 1 - k;
                const p = y * w + x,
                    o = p * 4,
                    e = (x + 1) * 3;
                if (alpha && rgba[o + 3] < 128) {
                    index[p] = clear;
                    continue;
                }
                const r = to8(rgba[o] + carry(cur[e])),
                    g = to8(rgba[o + 1] + carry(cur[e + 1])),
                    b = to8(rgba[o + 2] + carry(cur[e + 2]));
                const i = nearest(r, g, b);
                index[p] = i;
                if (!dither) continue;
                const c = palette[i];
                for (let ch = 0; ch < 3; ch++) {
                    const err = ([r, g, b][ch] - c[ch]) * DITHER_KEEP;
                    cur[e + dir * 3 + ch] += (err * 7) / 16;
                    next[e - dir * 3 + ch] += (err * 3) / 16;
                    next[e + ch] += (err * 5) / 16;
                    next[e + dir * 3 + ch] += err / 16;
                }
            }
            [cur, next] = [next, cur];
            next.fill(0);
        }
        return { index, palette };
    }

    function samePalette(a, b) {
        return a.length === b.length && a.every((c, i) => c.every((v, j) => v === b[i][j]));
    }

    // plays: 재생 횟수(0이면 무한). GIF 반복 횟수는 처음 한 번 뒤에 더 도는 수이고, 없으면 한 번만 돈다.
    // 시간은 앞에서부터 누적해 1/100초로 반올림하고, 0.02초가 안 되는 장면은 건너뛰어 다음 장면이 그 시간을 맡는다.
    function buildGif(frames, w, h, plays, alpha) {
        const encoder = gifenc.GIFEncoder();
        const repeat = plays === 0 ? 0 : plays - 1 || -1;
        let elapsed = 0,
            shown = 0;
        frames.forEach((f, i) => {
            elapsed += f.duration;
            const until = Math.round(elapsed / 10);
            const last = i === frames.length - 1;
            if (until - shown < 2 && !last) return;
            const transparentIndex = alpha ? f.palette.findIndex(c => c[3] === 0) : -1;
            encoder.writeFrame(f.index, w, h, {
                palette: f.palette,
                delay: frames.length === 1 ? 0 : Math.max(2, until - shown) * 10,
                repeat,
                transparent: transparentIndex >= 0,
                transparentIndex,
                // 투명한 곳으로 앞 장면이 비치지 않게 장면마다 지우고 그린다
                dispose: alpha ? 2 : 1,
            });
            shown = until;
        });
        encoder.finish();
        return encoder.bytes();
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
            b.fourcc('ANMF');
            b.u32(anmfSize(f) - 8);
            b.u24(0);
            b.u24(0);
            b.u24(w - 1);
            b.u24(h - 1);
            b.u24(Math.min(0xffffff, f.duration));
            b.u8(0x02); // 블렌딩 안 함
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
