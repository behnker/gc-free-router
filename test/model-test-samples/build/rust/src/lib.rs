//! The WCAG 2.2 contrast ratio of two colours given as 0xRRGGBB.

fn channel(c: u32) -> f64 {
    let s = c as f64 / 255.0;
    if s <= 0.04045 { s / 12.92 } else { ((s + 0.055) / 1.055).powf(2.4) }
}

fn luminance(rgb: u32) -> f64 {
    let r = channel((rgb >> 16) & 0xff);
    let g = channel((rgb >> 8) & 0xff);
    let b = channel(rgb & 0xff);
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// The contrast ratio times 1000, rounded to the nearest whole number.
#[no_mangle]
pub extern "C" fn contrast_milli(fg: u32, bg: u32) -> u32 {
    let (a, b) = (luminance(fg & 0xff_ffff), luminance(bg & 0xff_ffff));
    let (hi, lo) = if a > b { (a, b) } else { (b, a) };
    ((hi + 0.05) / (lo + 0.05) * 1000.0).round() as u32
}
