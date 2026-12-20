//! 最小 zip 目录读取器：与 `bridge/src/sheet/zip.ts` 同一套思路——只读中央目录，
//! 要哪个 part 再按偏移解哪个，表 XML 交给流式读取，扫够就停。

use flate2::read::DeflateDecoder;
use std::collections::HashMap;
use std::io::{BufReader, Read};

#[derive(Clone, Debug)]
pub struct Entry {
    /// 0 = store，8 = deflate。
    pub method: u16,
    pub comp_size: usize,
    pub size: usize,
    /// 本地文件头偏移。
    pub offset: usize,
}

pub type Result<T> = std::result::Result<T, String>;

fn u16le(buf: &[u8], at: usize) -> Option<u16> {
    let b = buf.get(at..at + 2)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn u32le(buf: &[u8], at: usize) -> Option<u32> {
    let b = buf.get(at..at + 4)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn u64le(buf: &[u8], at: usize) -> Option<u64> {
    let b = buf.get(at..at + 8)?;
    Some(u64::from_le_bytes(b.try_into().ok()?))
}

/** 读中央目录；不是 zip / 目录损坏就返回 None。 */
pub fn zip_index(buf: &[u8]) -> Option<HashMap<String, Entry>> {
    if buf.len() < 22 {
        return None;
    }
    let floor = buf.len().saturating_sub(66_000);
    let mut eocd = None;
    let mut i = buf.len() - 22;
    loop {
        if u32le(buf, i) == Some(0x0605_4b50) {
            eocd = Some(i);
            break;
        }
        if i == floor {
            break;
        }
        i -= 1;
    }
    let eocd = eocd?;

    let mut count = u16le(buf, eocd + 10)? as u64;
    let mut cd = u32le(buf, eocd + 16)? as u64;
    if count == 0xffff || cd == 0xffff_ffff {
        let loc = eocd.checked_sub(20)?;
        if u32le(buf, loc) != Some(0x0706_4b50) {
            return None;
        }
        let z = u64le(buf, loc + 8)? as usize;
        if z.checked_add(56)? > buf.len() || u32le(buf, z) != Some(0x0606_4b50) {
            return None;
        }
        count = u64le(buf, z + 32)?;
        cd = u64le(buf, z + 48)?;
    }

    let mut out = HashMap::new();
    let mut p = cd as usize;
    for _ in 0..count {
        if p.checked_add(46)? > buf.len() || u32le(buf, p) != Some(0x0201_4b50) {
            return None;
        }
        let method = u16le(buf, p + 10)?;
        let mut comp_size = u32le(buf, p + 20)? as u64;
        let mut size = u32le(buf, p + 24)? as u64;
        let name_len = u16le(buf, p + 28)? as usize;
        let extra_len = u16le(buf, p + 30)? as usize;
        let comment_len = u16le(buf, p + 32)? as usize;
        let mut offset = u32le(buf, p + 42)? as u64;
        let name_start = p + 46;
        let name_end = name_start.checked_add(name_len)?;
        let name = String::from_utf8_lossy(buf.get(name_start..name_end)?).into_owned();
        if comp_size == 0xffff_ffff || size == 0xffff_ffff || offset == 0xffff_ffff {
            let extra_end = name_end.checked_add(extra_len)?;
            let mut e = name_end;
            while e + 4 <= extra_end {
                let id = u16le(buf, e)?;
                let len = u16le(buf, e + 2)? as usize;
                if id == 0x0001 {
                    let mut q = e + 4;
                    let limit = q + len;
                    if size == 0xffff_ffff && q + 8 <= limit {
                        size = u64le(buf, q)?;
                        q += 8;
                    }
                    if comp_size == 0xffff_ffff && q + 8 <= limit {
                        comp_size = u64le(buf, q)?;
                        q += 8;
                    }
                    if offset == 0xffff_ffff && q + 8 <= limit {
                        offset = u64le(buf, q)?;
                    }
                    break;
                }
                e += 4 + len;
            }
        }
        out.insert(
            name.clone(),
            Entry {
                method,
                comp_size: usize::try_from(comp_size).ok()?,
                size: usize::try_from(size).ok()?,
                offset: usize::try_from(offset).ok()?,
            },
        );
        p = p.checked_add(46 + name_len + extra_len + comment_len)?;
    }
    Some(out)
}

fn data_start(buf: &[u8], entry: &Entry) -> Result<usize> {
    let p = entry.offset;
    if p + 30 > buf.len() || u32le(buf, p) != Some(0x0403_4b50) {
        return Err("zip 本地头损坏".into());
    }
    let name_len = u16le(buf, p + 26).ok_or_else(|| "zip 本地头损坏".to_string())? as usize;
    let extra_len = u16le(buf, p + 28).ok_or_else(|| "zip 本地头损坏".to_string())? as usize;
    let at = p + 30 + name_len + extra_len;
    if at
        .checked_add(entry.comp_size)
        .map_or(true, |end| end > buf.len())
    {
        return Err("zip 数据越界".into());
    }
    Ok(at)
}

/** 整条解出来：只给小 part（workbook / styles / sharedStrings）用。 */
pub fn entry_bytes(buf: &[u8], entry: &Entry) -> Result<Vec<u8>> {
    let at = data_start(buf, entry)?;
    let comp = &buf[at..at + entry.comp_size];
    match entry.method {
        0 => Ok(comp.to_vec()),
        8 => {
            let mut out = Vec::with_capacity(entry.size.min(64 * 1024 * 1024));
            let mut dec = DeflateDecoder::new(comp);
            dec.read_to_end(&mut out)
                .map_err(|err| format!("这个文件解不开：{err}"))?;
            Ok(out)
        }
        m => Err(format!("这个文件解不开：不支持的压缩方式 {m}")),
    }
}

/** 边解边喂：调用方扫够就停（丢掉 reader 即可，不必把整张表解完）。 */
pub fn entry_reader<'a>(buf: &'a [u8], entry: &Entry) -> Result<Box<dyn Read + 'a>> {
    let at = data_start(buf, entry)?;
    let comp = &buf[at..at + entry.comp_size];
    match entry.method {
        0 => Ok(Box::new(comp)),
        8 => Ok(Box::new(BufReader::with_capacity(
            64 * 1024,
            DeflateDecoder::new(comp),
        ))),
        m => Err(format!("这个文件解不开：不支持的压缩方式 {m}")),
    }
}
