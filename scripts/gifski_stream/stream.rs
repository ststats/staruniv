//! Streaming single-threaded encoder: frames go in one by one and GIF bytes come out as soon as
//! each frame is done, so memory stays bounded to the denoiser lookahead (no chunk boundaries).
use crate::denoise::*;
use crate::encoderust::RustEncoder;
use crate::*;
use std::cell::RefCell;

struct Sink(Rc<RefCell<Vec<u8>>>);
impl Write for Sink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.borrow_mut().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub struct Stream {
    writer: Writer,
    width: u32,
    height: u32,
    denoiser: Denoiser<(usize, f64, f64)>,
    ordinal: usize,
    pts: f64,
    pending: Option<DiffMessage>,
    importance_map: Option<Vec<u8>>,
    first_frame_has_transparency: Option<bool>,
    prev_frame_keeps: bool,
    frame_index: u32,
    screen: Option<gif_dispose::Screen>,
    enc: Option<RustEncoder<Sink>>,
    pts_in_delay_units: u64,
    written_frames: usize,
    /// write every input frame (unchanged ones as a 1×1 transparent frame) so that pieces of a split animation
    /// keep identical frame lists and timings
    keep_frames: bool,
    /// the first frame as given (after denoising) and as shown. When an area returns to what it was in the first frame
    /// (e.g. the background behind something that moved away), it is drawn with the colors shown then, so the restart
    /// of the loop doesn't flash it back to a different dither pattern
    first_src: Option<Vec<RGBA8>>,
    first_shown: Option<Vec<RGBA8>>,
    pub out: Rc<RefCell<Vec<u8>>>,
}

/// how far (per channel) a pixel may be from the first frame's to count as having returned to it. Small: in noisy
/// video, pixels near the first frame's values aren't the same picture, and forcing old colors there loses detail
const RETURN_TOLERANCE: u8 = 2;
/// how far (per channel) the palette color may be from the color shown in the first frame; otherwise keep the dithered one
const SNAP_TOLERANCE: u8 = 2;

/// palette index closest to `c`, if one is within SNAP_TOLERANCE on every channel
fn nearest_index(pal: &[RGB8], transparent: Option<u8>, c: RGBA8) -> Option<u8> {
    let mut best = (u32::MAX, 0u8);
    for (i, p) in pal.iter().enumerate() {
        if Some(i as u8) == transparent {
            continue;
        }
        let d = |a: u8, b: u8| (i32::from(a) - i32::from(b)).pow(2) as u32;
        let dist = d(p.r, c.r) + d(p.g, c.g) + d(p.b, c.b);
        if dist < best.0 {
            best = (dist, i as u8);
        }
    }
    let p = pal.get(usize::from(best.1))?;
    (best.0 != u32::MAX && p.r.abs_diff(c.r).max(p.g.abs_diff(c.g)).max(p.b.abs_diff(c.b)) <= SNAP_TOLERANCE).then_some(best.1)
}

impl Stream {
    pub fn new(width: u32, height: u32, quality: u8, keep_frames: bool) -> CatResult<Self> {
        let (_, writer) = crate::new(Settings { width: Some(width), height: Some(height), quality, fast: false, repeat: Repeat::Infinite })?;
        let out = Rc::new(RefCell::new(Vec::new()));
        Ok(Self {
            denoiser: Denoiser::new(width as usize, height as usize, writer.settings.motion_quality).map_err(|_| Error::WrongSize("size".into()))?,
            writer,
            width,
            height,
            ordinal: 0,
            pts: 0.,
            pending: None,
            importance_map: None,
            first_frame_has_transparency: None,
            prev_frame_keeps: false,
            frame_index: 0,
            screen: None,
            enc: Some(RustEncoder::new(Sink(out.clone()), Rc::new(Cell::new(0)))),
            pts_in_delay_units: 0,
            written_frames: 0,
            keep_frames,
            first_src: None,
            first_shown: None,
            out,
        })
    }

    /// `duration`: seconds this frame is shown
    pub fn add(&mut self, image: ImgVec<RGBA8>, duration: f64) -> CatResult<()> {
        let s = &self.writer.settings;
        let resized = resized_binary_alpha(image, Some(self.width), Some(self.height), s.matte)?;
        let blurred = less_smart_blur(resized.as_ref());
        self.ordinal += 1;
        self.denoiser
            .push_frame(resized.as_ref(), blurred.as_ref(), (self.ordinal, self.pts, duration))
            .map_err(|_| Error::WrongSize("frame size".into()))?;
        self.pts += duration;
        self.drain()
    }

    fn drain(&mut self) -> CatResult<()> {
        while let Denoised::Frame { importance_map, frame, meta: (ordinal_frame_number, pts, duration) } = self.denoiser.pop() {
            let (importance_map, ..) = importance_map.into_contiguous_buf();
            self.diff(Some(DiffMessage { importance_map, ordinal_frame_number, image: frame, pts, frame_duration: duration.max(1. / 100.) }))?;
        }
        Ok(())
    }

    pub fn finish(&mut self) -> CatResult<()> {
        self.denoiser.flush();
        self.drain()?;
        self.diff(None)?;
        if self.written_frames == 0 {
            return Err(Error::NoFrames);
        }
        self.enc = None; // writes the trailer
        Ok(())
    }

    // same as Writer::quantize_frames, one frame of lookahead
    fn diff(&mut self, next: Option<DiffMessage>) -> CatResult<()> {
        if let Some(n) = &next {
            if self.first_frame_has_transparency.is_none() {
                self.first_frame_has_transparency = Some(n.image.pixels().any(|px| px.a < 128));
            }
        }
        let Some(DiffMessage { image, pts, frame_duration, ordinal_frame_number, importance_map: new_importance_map }) = std::mem::replace(&mut self.pending, next) else {
            return Ok(());
        };
        let first_frame_has_transparency = self.first_frame_has_transparency.unwrap_or(false);
        if self.importance_map.is_none() {
            self.importance_map = Some(new_importance_map);
        }
        let dispose = if let Some(DiffMessage { image: next_image, .. }) = &self.pending {
            if !self.keep_frames && next_image.as_ref() == image.as_ref() {
                return Ok(());
            }
            if next_image.pixels().zip(image.pixels()).any(|(next, curr)| next.a < curr.a) {
                DisposalMethod::Background
            } else {
                DisposalMethod::Keep
            }
        } else if first_frame_has_transparency {
            DisposalMethod::Background
        } else {
            DisposalMethod::Keep
        };
        let importance_map = self.importance_map.take().ok_or(Error::ThreadSend)?;
        if self.keep_frames || !self.prev_frame_keeps || importance_map.iter().any(|&px| px > 0) {
            let end_pts = if let Some(DiffMessage { pts: next_pts, .. }) = &self.pending { *next_pts } else { pts + frame_duration };
            let has_next_frame = self.pending.is_some();
            self.encode_frame(image, importance_map, ordinal_frame_number, end_pts, dispose, first_frame_has_transparency, has_next_frame)?;
            self.frame_index += 1;
            self.prev_frame_keeps = dispose == DisposalMethod::Keep;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn encode_frame(&mut self, mut image: ImgVec<RGBA8>, importance_map: Vec<u8>, _ordinal: usize, end_pts: f64, dispose: DisposalMethod, first_frame_has_transparency: bool, has_next_frame: bool) -> CatResult<()> {
        let w = &self.writer;
        let frame_index = self.frame_index;
        let prev_frame_keeps = self.prev_frame_keeps;
        if frame_index == 0 {
            self.first_src = Some(image.pixels().collect());
        }
        // pixels that changed and are back to the first frame: aim at the colors shown then (snapped after remapping)
        let back: Vec<bool> = match (frame_index, &self.first_src, &self.first_shown) {
            (1.., Some(src), Some(_)) => image
                .pixels()
                .zip(src)
                .zip(&importance_map)
                .map(|((px, f), &m)| {
                    let near = |a: u8, b: u8| a.abs_diff(b) <= RETURN_TOLERANCE;
                    m > 0 && px.a == 255 && f.a == 255 && near(px.r, f.r) && near(px.g, f.g) && near(px.b, f.b)
                })
                .collect(),
            _ => Vec::new(),
        };
        let back = if back.contains(&true) { back } else { Vec::new() };
        if let Some(shown) = self.first_shown.as_ref().filter(|_| !back.is_empty()) {
            image.pixels_mut().zip(&back).zip(shown).filter(|((_, &b), _)| b).for_each(|((px, _), &c)| *px = c);
        }
        // Upstream redraws the unchanged background on some frames at high quality to refine it, which makes static
        // areas visibly shift over the first frames (and again when the loop restarts). Always keep it instead.
        if prev_frame_keeps {
            image.pixels_mut().zip(&importance_map).filter(|&(_, &m)| m == 0).for_each(|(px, _)| *px = RGBA8::new(0, 0, 0, 0));
        }
        let needs_transparency = frame_index > 0 || first_frame_has_transparency;
        let (liq, remap, liq_image, out_buf) = w.quantize(image, &importance_map, frame_index == 0, needs_transparency, prev_frame_keeps)?;

        // same as Writer::remap_frames
        let screen = self.screen.get_or_insert_with(|| gif_dispose::Screen::new(liq_image.width(), liq_image.height(), None));
        let pixels = screen.pixels_rgba();
        let screen_width = pixels.width() as u16;
        let screen_height = pixels.height() as u16;
        let mut screen_after_dispose = screen.dispose_only();
        let (mut image8, image8_pal) = {
            let bg = if frame_index != 0 { Some(screen_after_dispose.pixels_rgba()) } else { None };
            w.remap(liq, remap, liq_image, bg, out_buf)?
        };
        let (image8_pal, transparent_index) = transparent_index_from_palette(image8_pal, image8.as_mut());
        if let Some(shown) = self.first_shown.as_ref().filter(|_| !back.is_empty()) {
            // without dithering: the nearest color to what the first frame showed, pixel by pixel
            for ((ix, &b), &c) in image8.pixels_mut().zip(&back).zip(shown) {
                if b && Some(*ix) != transparent_index {
                    if let Some(near) = nearest_index(&image8_pal, transparent_index, c) {
                        *ix = near;
                    }
                }
            }
        }
        let (left, top) = if frame_index != 0 && has_next_frame {
            let (left, top, new_width, new_height) = trim_image(image8.as_ref(), &image8_pal, transparent_index, dispose, screen_after_dispose.pixels_rgba()).unwrap_or((0, 0, 1, 1));
            if new_width != image8.width() || new_height != image8.height() {
                let new_buf = image8.sub_image(left.into(), top.into(), new_width, new_height).to_contiguous_buf().0.into_owned();
                image8 = ImgVec::new(new_buf, new_width, new_height);
            }
            (left, top)
        } else {
            (0, 0)
        };
        screen_after_dispose.then_blit(Some(&image8_pal), dispose, left, top, image8.as_ref(), transparent_index)?;
        if frame_index == 0 {
            self.first_shown = self.screen.as_mut().map(|s| s.pixels_rgba().pixels().collect());
        }

        // same as Writer::write_frames
        let frame = RustEncoder::<Sink>::compress_frame(GIFFrame { left, top, image: image8, pal: image8_pal, transparent_index, dispose }, &w.settings)?;
        let delay = ((end_pts * 100_f64).round() as u64).saturating_sub(self.pts_in_delay_units).clamp(2, 30000) as u16;
        self.pts_in_delay_units += u64::from(delay);
        let settings = w.settings.s;
        self.enc.as_mut().ok_or(Error::Aborted)?.write_frame(frame, delay, screen_width, screen_height, &settings)?;
        self.written_frames += 1;
        Ok(())
    }
}

// ---- plain wasm exports (no glue): the host allocates with gs_alloc and hands the buffer over ----
#[no_mangle]
pub extern "C" fn gs_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn gs_new(width: u32, height: u32, quality: u32, keep_frames: u32) -> *mut Stream {
    // wasm has no threads: rayon then runs on this thread, but only if its pool starts before the first parallel call.
    // At higher imagequant speeds dithering can be that first call, and it then blocks (a panic in wasm)
    rayon_core::current_num_threads();
    match Stream::new(width, height, quality.clamp(1, 100) as u8, keep_frames != 0) {
        Ok(s) => Box::into_raw(Box::new(s)),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Takes ownership of `ptr` (`width*height*4` bytes from gs_alloc). Returns 0 on success
#[no_mangle]
pub unsafe extern "C" fn gs_add(s: *mut Stream, ptr: *mut u8, duration_ms: u32) -> i32 {
    let s = &mut *s;
    let n = (s.width * s.height) as usize;
    let px = Vec::from_raw_parts(ptr.cast::<RGBA8>(), n, n);
    let img = ImgVec::new(px, s.width as usize, s.height as usize);
    match s.add(img, f64::from(duration_ms) / 1000.) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn gs_finish(s: *mut Stream) -> i32 {
    match (*s).finish() {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn gs_out_ptr(s: *mut Stream) -> *const u8 {
    (*s).out.borrow().as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn gs_out_len(s: *mut Stream) -> usize {
    (*s).out.borrow().len()
}

#[no_mangle]
pub unsafe extern "C" fn gs_out_clear(s: *mut Stream) {
    (*s).out.borrow_mut().clear();
}

#[no_mangle]
pub unsafe extern "C" fn gs_free(s: *mut Stream) {
    drop(Box::from_raw(s));
}
