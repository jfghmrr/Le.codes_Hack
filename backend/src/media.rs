//! Photos at upload: the type comes from magic bytes (clients send every part
//! as `application/octet-stream`), decoding is bounded before any large
//! allocation, and the preview is a metadata-free JPEG in EXIF orientation.

use crate::error::ApiError;
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder,
    metadata::Orientation,
};
use std::{
    fs::File,
    io::{self, BufReader, Seek, SeekFrom},
    path::Path,
};

/// Bytes needed to recognise every supported type.
pub const SNIFF_LEN: usize = 12;
const MAX_PIXELS: u64 = 50_000_000;
const MAX_SIDE: u32 = 12_000;
const MIN_SIDE: u32 = 16;
const MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
const PREVIEW_SIDE: u32 = 1280;
const PREVIEW_QUALITY: u8 = 82;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaType {
    Jpeg,
    Png,
    Webp,
}

impl MediaType {
    pub fn sniff(head: &[u8]) -> Option<Self> {
        if head.starts_with(&[0xff, 0xd8, 0xff]) {
            Some(Self::Jpeg)
        } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if head.len() >= 12 && head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
            Some(Self::Webp)
        } else {
            None
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Webp => "webp",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Png => "image/png",
            Self::Webp => "image/webp",
        }
    }

    fn format(self) -> ImageFormat {
        match self {
            Self::Jpeg => ImageFormat::Jpeg,
            Self::Png => ImageFormat::Png,
            Self::Webp => ImageFormat::WebP,
        }
    }
}

#[derive(Debug)]
pub enum DecodeError {
    Undecodable(String),
    TooLarge(String),
    Io(io::Error),
}

impl From<DecodeError> for ApiError {
    fn from(error: DecodeError) -> Self {
        match error {
            DecodeError::Undecodable(message) => ApiError::unprocessable(message),
            DecodeError::TooLarge(message) => ApiError::too_large(message),
            DecodeError::Io(error) => error.into(),
        }
    }
}

fn classify(error: image::ImageError) -> DecodeError {
    match error {
        image::ImageError::Limits(_) => DecodeError::TooLarge(format!(
            "image is larger than {MAX_SIDE} px or {MAX_PIXELS} pixels"
        )),
        image::ImageError::IoError(error) if error.kind() != io::ErrorKind::UnexpectedEof => {
            DecodeError::Io(error)
        }
        other => DecodeError::Undecodable(format!("image cannot be decoded: {other}")),
    }
}

fn check_dimensions(width: u32, height: u32) -> Result<(), DecodeError> {
    if width < MIN_SIDE || height < MIN_SIDE {
        return Err(DecodeError::Undecodable(format!(
            "image is smaller than {MIN_SIDE} px"
        )));
    }
    if width > MAX_SIDE || height > MAX_SIDE || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(DecodeError::TooLarge(format!(
            "image is larger than {MAX_SIDE} px or {MAX_PIXELS} pixels"
        )));
    }
    Ok(())
}

/// EXIF orientation, or none when the file carries no readable tag.
fn orientation(reader: &mut BufReader<File>) -> Orientation {
    let exif = exif::Reader::new().read_from_container(reader).ok();
    exif.as_ref()
        .and_then(|exif| exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY))
        .and_then(|field| field.value.get_uint(0))
        .and_then(|value| u8::try_from(value).ok())
        .and_then(Orientation::from_exif)
        .unwrap_or(Orientation::NoTransforms)
}

/// Decodes the stored original and encodes its preview: longest side at
/// most 1280 px, EXIF orientation applied, no metadata. Blocking.
pub fn make_preview(path: &Path, media: MediaType) -> Result<Vec<u8>, DecodeError> {
    let mut reader = BufReader::new(File::open(path).map_err(DecodeError::Io)?);
    let orientation = orientation(&mut reader);
    reader.seek(SeekFrom::Start(0)).map_err(DecodeError::Io)?;
    let mut image = ImageReader::with_format(reader, media.format());
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    image.limits(limits);
    let decoder = image.into_decoder().map_err(classify)?;
    let (width, height) = decoder.dimensions();
    check_dimensions(width, height)?;
    if decoder.total_bytes() > MAX_DECODE_BYTES {
        return Err(DecodeError::TooLarge("decoded image is too large".into()));
    }
    let image = DynamicImage::from_decoder(decoder).map_err(classify)?;
    // The bounding box is square, so scaling before rotating gives the same
    // preview at a fraction of the memory.
    let mut preview = if width.max(height) > PREVIEW_SIDE {
        image.thumbnail(PREVIEW_SIDE, PREVIEW_SIDE)
    } else {
        image
    };
    preview.apply_orientation(orientation);
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, PREVIEW_QUALITY)
        .encode_image(&preview.into_rgb8())
        .map_err(classify)?;
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, RgbImage};
    use std::io::Write;

    /// A TIFF block with one tag: Orientation = `value`.
    fn exif_orientation(value: u8) -> Vec<u8> {
        let mut tiff = b"MM\x00\x2a\x00\x00\x00\x08\x00\x01".to_vec();
        tiff.extend_from_slice(&[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01]);
        tiff.extend_from_slice(&[0x00, value, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        tiff
    }

    fn jpeg(width: u32, height: u32, exif: Option<Vec<u8>>) -> Vec<u8> {
        let image = RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        });
        let mut bytes = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 90);
        if let Some(exif) = exif {
            encoder.set_exif_metadata(exif).unwrap();
        }
        encoder.encode_image(&image).unwrap();
        bytes
    }

    fn preview_of(bytes: &[u8], media: MediaType) -> Result<Vec<u8>, DecodeError> {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(bytes).unwrap();
        make_preview(file.path(), media)
    }

    fn size(jpeg: &[u8]) -> (u32, u32) {
        let image = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg).unwrap();
        (image.width(), image.height())
    }

    #[test]
    fn sniffs_magic_bytes_only() {
        assert_eq!(
            MediaType::sniff(&[0xff, 0xd8, 0xff, 0xe0]),
            Some(MediaType::Jpeg)
        );
        assert_eq!(
            MediaType::sniff(b"\x89PNG\r\n\x1a\n...."),
            Some(MediaType::Png)
        );
        assert_eq!(
            MediaType::sniff(b"RIFF\x10\x00\x00\x00WEBPVP8 "),
            Some(MediaType::Webp)
        );
        assert_eq!(MediaType::sniff(b"RIFF\x10\x00\x00\x00WAVEfmt "), None);
        assert_eq!(MediaType::sniff(b"GIF89a......"), None);
        assert_eq!(MediaType::sniff(b"<svg"), None);
        assert_eq!(MediaType::sniff(&[]), None);
    }

    #[test]
    fn preview_is_bounded_oriented_and_stripped() {
        let original = jpeg(2000, 1000, Some(exif_orientation(6)));
        assert!(original.windows(4).any(|w| w == &b"Exif"[..]));
        let preview = preview_of(&original, MediaType::Jpeg).unwrap();
        // Rotated by 90 degrees and scaled to fit 1280 px.
        assert_eq!(size(&preview), (640, 1280));
        assert!(!preview.windows(4).any(|w| w == &b"Exif"[..]));
        let small = preview_of(&jpeg(300, 200, None), MediaType::Jpeg).unwrap();
        assert_eq!(size(&small), (300, 200));
    }

    #[test]
    fn png_and_webp_previews() {
        let image = RgbImage::from_pixel(64, 32, image::Rgb([10, 200, 30]));
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(image.as_raw(), 64, 32, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert_eq!(MediaType::sniff(&png), Some(MediaType::Png));
        assert_eq!(size(&preview_of(&png, MediaType::Png).unwrap()), (64, 32));
        let mut webp = Vec::new();
        image::codecs::webp::WebPEncoder::new_lossless(&mut webp)
            .write_image(image.as_raw(), 64, 32, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert_eq!(MediaType::sniff(&webp), Some(MediaType::Webp));
        assert_eq!(size(&preview_of(&webp, MediaType::Webp).unwrap()), (64, 32));
    }

    #[test]
    fn rejects_undecodable_and_out_of_bounds_images() {
        let mut broken = vec![0xff, 0xd8, 0xff, 0xe0];
        broken.extend_from_slice(&[0x13; 64]);
        assert!(matches!(
            preview_of(&broken, MediaType::Jpeg),
            Err(DecodeError::Undecodable(_))
        ));
        assert!(matches!(
            preview_of(&jpeg(8, 8, None), MediaType::Jpeg),
            Err(DecodeError::Undecodable(_))
        ));
        let wide = RgbImage::new(12_001, 16);
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(wide.as_raw(), 12_001, 16, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert!(matches!(
            preview_of(&png, MediaType::Png),
            Err(DecodeError::TooLarge(_))
        ));
        assert!(check_dimensions(7_071, 7_071).is_ok());
        assert!(matches!(
            check_dimensions(10_000, 5_001),
            Err(DecodeError::TooLarge(_))
        ));
    }
}
