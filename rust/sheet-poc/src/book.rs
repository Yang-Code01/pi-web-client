//! xlsx 书级元数据 + 窗口读取（PoC 版：不含条件格式 / 样式 / 公式计算 / 引用贴附）。

use crate::zip::{self, Entry};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::Serialize;
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufReader, Read};
use std::rc::Rc;

pub type Result<T> = std::result::Result<T, String>;

const FULL_MAX_CELLS: usize = 100_000;
const LIGHT_MAX_CELLS: usize = 1_000_000;
const PREFIX_BYTES: usize = 256 * 1024;

pub fn tier_of(cells: usize) -> &'static str {
    if cells <= FULL_MAX_CELLS {
        "full"
    } else if cells <= LIGHT_MAX_CELLS {
        "light"
    } else {
        "none"
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct WireCell {
    pub r: usize,
    pub c: usize,
    pub k: &'static str,
    pub t: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    #[serde(rename = "noCache", skip_serializing_if = "Option::is_none")]
    pub no_cache: Option<bool>,
}

#[derive(Serialize, Clone, Debug)]
pub struct WireRow {
    pub r: usize,
    pub cells: Vec<WireCell>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SheetWindow {
    pub sheet: String,
    pub r0: usize,
    pub r1: usize,
    pub c0: usize,
    pub c1: usize,
    pub rows: Vec<WireRow>,
    pub bytes: u64,
    pub part_bytes: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct MergedRange {
    pub r0: usize,
    pub c0: usize,
    pub r1: usize,
    pub c1: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct FreezePane {
    pub rows: usize,
    pub cols: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SheetInfo {
    pub name: String,
    pub rows: usize,
    pub cols: usize,
    pub cells: usize,
    pub tier: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merges: Option<Vec<MergedRange>>,
    pub col_widths: Vec<usize>,
    pub default_row_h: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_h: Option<BTreeMap<usize, usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_rows: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_cols: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freeze: Option<FreezePane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_cache: Option<usize>,
}

#[derive(Serialize, Clone, Debug)]
pub struct WorkbookMeta {
    pub name: String,
    pub rows: usize,
    pub cols: usize,
    pub sheets: Vec<SheetInfo>,
    pub charts: bool,
}

#[derive(Default, Clone, Debug)]
pub struct Features {
    pub cf: bool,
    pub filter: bool,
    pub valid: bool,
    pub drawing: bool,
    pub hyperlink: bool,
    pub notes: bool,
}

pub struct Book {
    pub meta: WorkbookMeta,
    pub parts: HashMap<String, String>,
    pub dir: HashMap<String, Entry>,
    pub tiers: HashMap<String, &'static str>,
    pub features: HashMap<String, Features>,
    pub tab_colors: HashMap<String, String>,
    pub styles_xml: Option<String>,
    pub theme_xml: Option<String>,
    pub date1904: bool,
    strings: Option<Vec<String>>,
    strings_rich: bool,
}

// ---------- 引用解析 ----------

pub fn col_index(letters: &[u8]) -> Option<usize> {
    if letters.is_empty() || letters.len() > 3 {
        return None;
    }
    let mut c = 0usize;
    for &b in letters {
        let u = b.to_ascii_uppercase();
        if !u.is_ascii_uppercase() {
            return None;
        }
        c = c.checked_mul(26)?.checked_add((u - b'A' + 1) as usize)?;
    }
    c.checked_sub(1)
}

pub fn parse_ref(input: &str) -> Option<(usize, usize)> {
    let s = input.trim();
    let bytes = s.as_bytes();
    let mut i = 0;
    if bytes.get(i) == Some(&b'$') {
        i += 1;
    }
    let cstart = i;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    let col = col_index(&bytes[cstart..i])?;
    if bytes.get(i) == Some(&b'$') {
        i += 1;
    }
    let rstart = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i != bytes.len() || rstart == i {
        return None;
    }
    let row: usize = s[rstart..i].parse().ok()?;
    if row == 0 {
        return None;
    }
    Some((row - 1, col))
}

pub fn parse_range(input: &str) -> Option<MergedRange> {
    let (a, b) = input.split_once(':')?;
    let (ar, ac) = parse_ref(a)?;
    let (br, bc) = parse_ref(b)?;
    Some(MergedRange {
        r0: ar.min(br),
        c0: ac.min(bc),
        r1: ar.max(br),
        c1: ac.max(bc),
    })
}

fn find_sub(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

fn dimension_of(xml: &str) -> Option<(usize, usize)> {
    let pos = xml.find("<dimension")?;
    let tail = &xml[pos..];
    let gt = tail.find('>')?;
    let tag = &tail[..gt];
    let start = tag.find("ref=\"")? + 5;
    let end = tag[start..].find('"')? + start;
    let value = &tag[start..end];
    let (a, b) = match value.split_once(':') {
        Some((a, b)) => (a, b),
        None => (value, value),
    };
    let _first = parse_ref(a)?;
    let last = parse_ref(b)?;
    Some((last.0 + 1, last.1 + 1))
}

fn extent_of_xml(xml: &str) -> (usize, usize) {
    let mut rows = 0usize;
    let mut cols = 0usize;
    if let Some(pos) = xml.find("<dimension") {
        let tail = &xml[pos..];
        if let Some(gt) = tail.find('>') {
            let tag = &tail[..gt];
            if let Some(start) = tag.find("ref=\"") {
                let start = start + 5;
                if let Some(end) = tag[start..].find('"') {
                    let value = &tag[start..start + end];
                    let (a, b) = value.split_once(':').unwrap_or((value, value));
                    if let (Some(_f), Some(l)) = (parse_ref(a), parse_ref(b)) {
                        return (l.0 + 1, l.1 + 1);
                    }
                }
            }
        }
    }
    let mut rest = xml;
    while let Some(pos) = rest.find("<c ") {
        rest = &rest[pos + 3..];
        if let Some(gt) = rest.find('>') {
            let tag = &rest[..gt];
            if let Some(start) = tag.find("r=\"") {
                let start = start + 3;
                if let Some(end) = tag[start..].find('"') {
                    if let Some((r, c)) = parse_ref(&tag[start..start + end]) {
                        rows = rows.max(r + 1);
                        cols = cols.max(c + 1);
                    }
                }
            }
        }
    }
    let mut rest = xml;
    while let Some(pos) = rest.find("<row ") {
        rest = &rest[pos + 5..];
        if let Some(gt) = rest.find('>') {
            let tag = &rest[..gt];
            if let Some(start) = tag.find("r=\"") {
                let start = start + 3;
                if let Some(end) = tag[start..].find('"') {
                    if let Ok(r) = tag[start..start + end].trim().parse::<usize>() {
                        let _ = r;
                        rows = rows.max(r);
                    }
                }
            }
        }
    }
    (rows, cols)
}

// ---------- 小工具 ----------

fn attr_value(e: &BytesStart, key: &[u8]) -> Option<String> {
    for a in e.attributes().with_checks(false) {
        if let Ok(a) = a {
            if a.key.as_ref() == key {
                return Some(
                    a.unescape_value()
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| String::from_utf8_lossy(&a.value).into_owned()),
                );
            }
        }
    }
    None
}

fn attr_f64(e: &BytesStart, key: &[u8]) -> Option<f64> {
    let s = attr_value(e, key)?;
    let v: f64 = s.trim().parse().ok()?;
    if v.is_finite() {
        Some(v)
    } else {
        None
    }
}

fn attr_flag(e: &BytesStart, key: &[u8]) -> bool {
    match attr_value(e, key) {
        Some(v) => {
            let l = v.trim().to_ascii_lowercase();
            l == "1" || l == "true"
        }
        None => false,
    }
}

fn width_px(chars: f64) -> usize {
    ((chars * 7.0).round() + 5.0).clamp(24.0, 600.0) as usize
}

fn height_px(pt: f64) -> usize {
    (pt * 4.0 / 3.0).round().max(0.0) as usize
}

fn text_of(ev: &quick_xml::events::BytesText) -> String {
    ev.xml_content()
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| String::from_utf8_lossy(ev.as_ref()).into_owned())
}

fn ref_text(ev: &quick_xml::events::BytesRef) -> String {
    if let Ok(Some(ch)) = ev.resolve_char_ref() {
        return ch.to_string();
    }
    let name = ev.xml_content().map(|c| c.into_owned()).unwrap_or_default();
    match name.as_str() {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        other => format!("&{other};"),
    }
}

// ---------- book / package ----------

fn normalize_part(target: &str) -> String {
    let t = target.trim().trim_start_matches('/');
    if t.starts_with("xl/") {
        t.to_string()
    } else {
        format!("xl/{t}")
    }
}

fn part_text(buf: &[u8], dir: &HashMap<String, Entry>, name: &str) -> Option<String> {
    let e = dir.get(name)?;
    let bytes = zip::entry_bytes(buf, e).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn parse_rels(xml: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.name().as_ref() == b"Relationship" {
                    let id = attr_value(&e, b"Id");
                    let target = attr_value(&e, b"Target");
                    if let (Some(id), Some(target)) = (id, target) {
                        out.insert(id, normalize_part(&target));
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

struct SheetDecl {
    name: String,
    rid: String,
    state: String,
}

fn parse_workbook_sheets(xml: &str) -> Vec<SheetDecl> {
    let mut out = Vec::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.name().as_ref() == b"sheet" {
                    let name = attr_value(&e, b"name").unwrap_or_default();
                    let rid = attr_value(&e, b"r:id").unwrap_or_default();
                    let state = attr_value(&e, b"state").unwrap_or_default();
                    out.push(SheetDecl { name, rid, state });
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn read_prefix<R: Read>(mut reader: R, limit: usize) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    while out.len() < limit {
        let want = (limit - out.len()).min(buf.len());
        match reader.read(&mut buf[..want]) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                out.extend_from_slice(&buf[..n]);
                if let Some(pos) = find_sub(&out, b"<dimension") {
                    if out[pos..].contains(&b'>') {
                        break;
                    }
                }
            }
        }
    }
    out
}

// ---------- sheet extras ----------

#[derive(Clone, Debug)]
struct Extras {
    merges: Vec<MergedRange>,
    widths: HashMap<usize, usize>,
    default_w: usize,
    default_h: usize,
    row_h: BTreeMap<usize, usize>,
    hidden_rows: Vec<usize>,
    hidden_cols: Vec<usize>,
    grid_lines: bool,
    freeze: Option<FreezePane>,
}

impl Default for Extras {
    fn default() -> Self {
        Extras {
            merges: Vec::new(),
            widths: HashMap::new(),
            default_w: width_px(8.43),
            default_h: height_px(15.0),
            row_h: BTreeMap::new(),
            hidden_rows: Vec::new(),
            hidden_cols: Vec::new(),
            grid_lines: true,
            freeze: None,
        }
    }
}

fn apply_meta_tag(e: &BytesStart, ex: &mut Extras, seen_view: &mut bool, seen_pane: &mut bool) {
    match e.name().as_ref() {
        b"mergeCell" => {
            if let Some(r) = attr_value(e, b"ref") {
                if let Some(m) = parse_range(&r) {
                    ex.merges.push(m);
                }
            }
        }
        b"sheetFormatPr" => {
            if let Some(v) = attr_f64(e, b"defaultColWidth") {
                if v > 0.0 {
                    ex.default_w = width_px(v);
                }
            }
            if let Some(v) = attr_f64(e, b"defaultRowHeight") {
                if v > 0.0 {
                    ex.default_h = height_px(v);
                }
            }
        }
        b"col" => {
            let min = attr_f64(e, b"min").unwrap_or(0.0) as i64;
            let max = attr_f64(e, b"max").unwrap_or(0.0) as i64;
            if min >= 1 && max >= min {
                let hidden = attr_flag(e, b"hidden");
                let w = attr_f64(e, b"width")
                    .or_else(|| attr_f64(e, b"customWidth"))
                    .filter(|v| *v > 0.0)
                    .map(width_px)
                    .unwrap_or(ex.default_w);
                let hi = max.min(1000) as usize;
                for c in (min - 1) as usize..hi {
                    if hidden {
                        ex.widths.insert(c, 0);
                        ex.hidden_cols.push(c);
                    } else {
                        ex.widths.insert(c, w);
                    }
                }
            }
        }
        b"row" => {
            if let Some(r) = attr_f64(e, b"r") {
                if r >= 1.0 {
                    let idx = (r - 1.0) as usize;
                    if attr_flag(e, b"hidden") {
                        ex.hidden_rows.push(idx);
                        ex.row_h.insert(idx, 0);
                    } else if let Some(ht) = attr_f64(e, b"ht") {
                        if ht > 0.0 {
                            ex.row_h.insert(idx, height_px(ht));
                        }
                    }
                }
            }
        }
        b"sheetView" => {
            if !*seen_view {
                *seen_view = true;
                if let Some(v) = attr_value(e, b"showGridLines") {
                    let l = v.trim().to_ascii_lowercase();
                    if l == "0" || l == "false" {
                        ex.grid_lines = false;
                    }
                }
            }
        }
        b"pane" => {
            if !*seen_pane {
                *seen_pane = true;
                let state = attr_value(e, b"state").unwrap_or_default();
                if state.starts_with("frozen") {
                    let y = attr_f64(e, b"ySplit").unwrap_or(0.0);
                    let x = attr_f64(e, b"xSplit").unwrap_or(0.0);
                    if y > 0.0 || x > 0.0 {
                        ex.freeze = Some(FreezePane {
                            rows: y.max(0.0).trunc() as usize,
                            cols: x.max(0.0).trunc() as usize,
                        });
                    }
                }
            }
        }
        _ => {}
    }
}

fn note_feature(e: &BytesStart, f: &mut Features) {
    match e.name().as_ref() {
        b"conditionalFormatting" => f.cf = true,
        b"autoFilter" => f.filter = true,
        b"dataValidations" => f.valid = true,
        b"drawing" => f.drawing = true,
        b"hyperlink" => f.hyperlink = true,
        _ => {}
    }
}

fn scan_sheet_meta(buf: &[u8], entry: &Entry) -> Result<(Extras, usize, Features)> {
    let reader = zip::entry_reader(buf, entry)?;
    let mut xml = Reader::from_reader(BufReader::new(reader));
    let mut ex = Extras::default();
    let mut feats = Features::default();
    let mut no_cache = 0usize;
    let mut seen_view = false;
    let mut seen_pane = false;
    let mut in_cell = false;
    let mut cell_has_f = false;
    let mut cell_v_empty = true;
    let mut in_v = false;
    let mut v_text = String::new();
    let mut xbuf = Vec::new();

    loop {
        match xml.read_event_into(&mut xbuf) {
            Ok(Event::Start(e)) => {
                apply_meta_tag(&e, &mut ex, &mut seen_view, &mut seen_pane);
                note_feature(&e, &mut feats);
                match e.name().as_ref() {
                    b"c" => {
                        in_cell = true;
                        cell_has_f = false;
                        cell_v_empty = true;
                        in_v = false;
                        v_text.clear();
                    }
                    b"f" => {
                        if in_cell {
                            cell_has_f = true;
                        }
                    }
                    b"v" => {
                        if in_cell {
                            in_v = true;
                            v_text.clear();
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                apply_meta_tag(&e, &mut ex, &mut seen_view, &mut seen_pane);
                note_feature(&e, &mut feats);
                match e.name().as_ref() {
                    b"f" => {
                        if in_cell {
                            cell_has_f = true;
                        }
                    }
                    b"v" => {
                        if in_cell {
                            v_text.clear();
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(e)) => match e.name().as_ref() {
                b"c" => {
                    if in_cell && cell_has_f && cell_v_empty {
                        no_cache += 1;
                    }
                    in_cell = false;
                    cell_has_f = false;
                    cell_v_empty = true;
                    in_v = false;
                    v_text.clear();
                }
                b"v" => {
                    if in_cell {
                        if !v_text.trim().is_empty() {
                            cell_v_empty = false;
                        }
                        in_v = false;
                    }
                }
                _ => {}
            },
            Ok(Event::Text(t)) => {
                if in_v && in_cell {
                    v_text.push_str(&text_of(&t));
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if in_v && in_cell {
                    v_text.push_str(&ref_text(&r));
                }
            }
            Ok(Event::CData(c)) => {
                if in_v && in_cell {
                    v_text.push_str(&String::from_utf8_lossy(&c));
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("sheet_decode: 这个文件解不开：{e}")),
            _ => {}
        }
        xbuf.clear();
    }
    Ok((ex, no_cache, feats))
}

fn sheet_info(
    name: &str,
    rows: usize,
    cols: usize,
    state: &str,
    ex: &Extras,
    no_cache: usize,
) -> SheetInfo {
    let cells = rows.saturating_mul(cols);
    let tier = tier_of(cells);
    let max_col = ex.widths.keys().map(|k| k + 1).max().unwrap_or(0);
    let width_len = cols.max(max_col);
    let mut col_widths = Vec::with_capacity(width_len);
    for c in 0..width_len {
        col_widths.push(*ex.widths.get(&c).unwrap_or(&ex.default_w));
    }
    let hidden = state == "hidden" || state == "veryHidden";
    SheetInfo {
        name: name.to_string(),
        rows,
        cols,
        cells,
        tier,
        hidden: if hidden { Some(true) } else { None },
        merges: if ex.merges.is_empty() {
            None
        } else {
            Some(ex.merges.clone())
        },
        col_widths,
        default_row_h: ex.default_h,
        row_h: if ex.row_h.is_empty() {
            None
        } else {
            Some(ex.row_h.clone())
        },
        hidden_rows: if ex.hidden_rows.is_empty() {
            None
        } else {
            Some(ex.hidden_rows.clone())
        },
        hidden_cols: if ex.hidden_cols.is_empty() {
            None
        } else {
            Some(ex.hidden_cols.clone())
        },
        grid_lines: if ex.grid_lines { None } else { Some(false) },
        freeze: ex.freeze.clone(),
        no_cache: if no_cache > 0 { Some(no_cache) } else { None },
    }
}

pub fn read_book(buf: &[u8]) -> Result<Book> {
    if buf.len() < 4 || &buf[0..2] != b"PK" {
        return Err("sheet_unsupported: 这个格式这里不支持，用本机程序打开".into());
    }
    let dir = zip::zip_index(buf)
        .ok_or_else(|| "sheet_unsupported: 这个格式这里不支持，用本机程序打开".to_string())?;
    let workbook = part_text(buf, &dir, "xl/workbook.xml")
        .ok_or_else(|| "sheet_unsupported: 这个文件里没有工作簿".to_string())?;
    let rels = part_text(buf, &dir, "xl/_rels/workbook.xml.rels")
        .map(|x| parse_rels(&x))
        .unwrap_or_default();
    let decls = parse_workbook_sheets(&workbook);
    let mut sheets = Vec::new();
    let mut parts = HashMap::new();
    let mut tiers = HashMap::new();
    let mut features = HashMap::new();
    let mut tab_colors = HashMap::new();
    for d in decls {
        let Some(part) = rels.get(&d.rid).cloned() else {
            continue;
        };
        let Some(entry) = dir.get(&part).cloned() else {
            continue;
        };
        let prefix = read_prefix(zip::entry_reader(buf, &entry)?, PREFIX_BYTES);
        let prefix_text = String::from_utf8_lossy(&prefix).into_owned();
        if let Some(tag) = tab_color_tag(&prefix_text) {
            tab_colors.insert(d.name.clone(), tag);
        }
        let dim = dimension_of(&prefix_text);
        let (rows, cols) = match dim {
            Some(x) => x,
            None => {
                let xml = zip::entry_bytes(buf, &entry)
                    .map(|b| String::from_utf8_lossy(&b).into_owned())
                    .unwrap_or_default();
                extent_of_xml(&xml)
            }
        };
        let cells = rows.saturating_mul(cols);
        let tier = tier_of(cells);
        let (extras, no_cache, mut feats) = if tier == "none" {
            (Extras::default(), 0, Features::default())
        } else {
            scan_sheet_meta(buf, &entry)
                .unwrap_or_else(|_| (Extras::default(), 0, Features::default()))
        };
        feats.notes = has_comments_rel(buf, &dir, &part);
        let info = sheet_info(&d.name, rows, cols, &d.state, &extras, no_cache);
        sheets.push(info);
        features.insert(d.name.clone(), feats);
        parts.insert(d.name.clone(), part);
        tiers.insert(d.name, tier);
    }
    if sheets.is_empty() {
        return Err("sheet_unsupported: 这个工作簿里没有工作表".into());
    }
    let meta = WorkbookMeta {
        name: sheets[0].name.clone(),
        rows: sheets[0].rows,
        cols: sheets[0].cols,
        sheets,
        charts: dir.keys().any(|k| k.starts_with("xl/charts/chart")),
    };
    let styles_xml = part_text(buf, &dir, "xl/styles.xml");
    let theme_xml = part_text(buf, &dir, "xl/theme/theme1.xml");
    Ok(Book {
        meta,
        parts,
        dir,
        tiers,
        features,
        tab_colors,
        styles_xml,
        theme_xml,
        date1904: workbook_date1904(&workbook),
        strings: None,
        strings_rich: false,
    })
}

fn tab_color_tag(xml: &str) -> Option<String> {
    let start = xml.find("<tabColor")?;
    let rest = &xml[start + "<tabColor".len()..];
    let first = rest.chars().next()?;
    if !(first.is_whitespace() || first == '/' || first == '>') {
        return None;
    }
    let end = rest.find('>')?;
    Some(format!("<tabColor{}", &rest[..=end]))
}

fn workbook_date1904(xml: &str) -> bool {
    let mut reader = Reader::from_reader(xml.as_bytes());
    let mut x = Vec::new();
    loop {
        match reader.read_event_into(&mut x) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.name().as_ref() == b"workbookPr" {
                    if let Some(v) = attr_value(&e, b"date1904") {
                        let t = v.trim().to_ascii_lowercase();
                        return t == "1" || t == "true";
                    }
                    return false;
                }
            }
            Ok(Event::Eof) | Err(_) => return false,
            _ => {}
        }
        x.clear();
    }
}

fn has_comments_rel(buf: &[u8], dir: &HashMap<String, Entry>, part: &str) -> bool {
    let Some(pos) = part.rfind('/') else {
        return false;
    };
    let rels_name = format!("{}_rels/{}.rels", &part[..=pos], &part[pos + 1..]);
    let Some(xml) = part_text(buf, dir, &rels_name) else {
        return false;
    };
    let mut reader = Reader::from_reader(xml.as_bytes());
    let mut x = Vec::new();
    loop {
        match reader.read_event_into(&mut x) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.name().as_ref() == b"Relationship" {
                    if let Some(t) = attr_value(&e, b"Type") {
                        if t.to_ascii_lowercase().ends_with("/comments") {
                            return true;
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => return false,
            _ => {}
        }
        x.clear();
    }
}

// ---------- sharedStrings ----------

fn shared_strings(buf: &[u8], dir: &HashMap<String, Entry>) -> (Vec<String>, bool) {
    let Some(e) = dir.get("xl/sharedStrings.xml") else {
        return (Vec::new(), false);
    };
    let Ok(bytes) = zip::entry_bytes(buf, e) else {
        return (Vec::new(), false);
    };
    let mut out = Vec::new();
    let mut rich = false;
    let mut reader = Reader::from_reader(bytes.as_slice());
    let mut x = Vec::new();
    let mut in_si = false;
    let mut in_t = false;
    let mut rph = 0usize;
    let mut cur = String::new();
    loop {
        match reader.read_event_into(&mut x) {
            Ok(Event::Start(ev)) => match ev.name().as_ref() {
                b"si" => {
                    in_si = true;
                    cur.clear();
                }
                b"r" if in_si => rich = true,
                b"rPh" => {
                    rph += 1;
                }
                b"t" if in_si && rph == 0 => in_t = true,
                _ => {}
            },
            Ok(Event::End(ev)) => match ev.name().as_ref() {
                b"t" => in_t = false,
                b"rPh" => rph = rph.saturating_sub(1),
                b"si" => {
                    in_si = false;
                    in_t = false;
                    out.push(std::mem::take(&mut cur));
                }
                _ => {}
            },
            Ok(Event::Empty(ev)) => {
                if in_si && ev.name().as_ref() == b"r" {
                    rich = true;
                }
            }
            Ok(Event::Text(t)) => {
                if in_si && in_t && rph == 0 {
                    cur.push_str(&text_of(&t));
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if in_si && in_t && rph == 0 {
                    cur.push_str(&ref_text(&r));
                }
            }
            Ok(Event::CData(c)) => {
                if in_si && in_t && rph == 0 {
                    cur.push_str(&String::from_utf8_lossy(&c));
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        x.clear();
    }
    (out, rich)
}

impl Book {
    /// 确保共享字符串已解析；返回是否含富文本 run。
    pub fn ensure_strings(&mut self, buf: &[u8]) -> bool {
        if self.strings.is_none() {
            let (list, rich) = shared_strings(buf, &self.dir);
            self.strings = Some(list);
            self.strings_rich = rich;
        }
        self.strings_rich
    }

    pub fn strings(&self) -> &[String] {
        self.strings.as_deref().unwrap_or(&[])
    }
}

// ---------- window ----------

struct CellParse {
    r: usize,
    c: usize,
    kind: String,
    styled: f64,
    v: String,
    f: String,
    inline_text: String,
    in_v: bool,
    in_f: bool,
    in_is: bool,
    in_t: bool,
}

impl CellParse {
    fn new(r: usize, c: usize, kind: String, styled: f64) -> Self {
        CellParse {
            r,
            c,
            kind,
            styled,
            v: String::new(),
            f: String::new(),
            inline_text: String::new(),
            in_v: false,
            in_f: false,
            in_is: false,
            in_t: false,
        }
    }
}

struct CountingReader<R: Read> {
    inner: R,
    count: Rc<Cell<u64>>,
}

impl<R: Read> Read for CountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.count.set(self.count.get() + n as u64);
        Ok(n)
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct RawCell {
    pub r: usize,
    pub c: usize,
    pub k: String,
    pub cached: bool,
    pub v: String,
    pub f: String,
    pub inline: String,
    pub s: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub st: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct RawRow {
    pub r: usize,
    pub cells: Vec<RawCell>,
}

#[derive(Serialize, Clone, Debug)]
pub struct RawWindow {
    pub rows: Vec<RawRow>,
    pub bytes: u64,
    pub part_bytes: u64,
}

fn styled_attr(e: &BytesStart) -> f64 {
    let Some(v) = attr_value(e, b"s") else {
        return 0.0; // Number("") = 0，与 TS 的默认 style 0 对齐
    };
    let t = v.trim();
    if t.is_empty() {
        return 0.0;
    }
    match t.parse::<f64>() {
        Ok(n) if n.is_finite() && n <= 4095.0 => n,
        _ => -1.0,
    }
}

fn raw_from_parse(p: CellParse) -> RawCell {
    let cached = !p.v.trim().is_empty();
    RawCell {
        r: p.r,
        c: p.c,
        k: p.kind,
        cached,
        v: p.v,
        f: p.f.trim().to_string(),
        inline: p.inline_text,
        s: p.styled,
        st: None,
    }
}

fn scan_raw(
    buf: &[u8],
    entry: &Entry,
    r0: usize,
    r1: usize,
    c0: usize,
    c1: usize,
) -> Result<RawWindow> {
    let part_bytes = entry.size as u64;
    let counting = Rc::new(Cell::new(0u64));
    let inner = zip::entry_reader(buf, entry)?;
    let counted = CountingReader {
        inner,
        count: counting.clone(),
    };
    let mut xml = Reader::from_reader(BufReader::with_capacity(64 * 1024, counted));
    let mut xbuf = Vec::new();
    let mut rows: Vec<RawRow> = Vec::new();
    let mut cur_cells: Vec<RawCell> = Vec::new();
    let mut cur_row: Option<usize> = None;
    let mut row_visible = false;
    let mut cell: Option<CellParse> = None;

    'events: loop {
        match xml.read_event_into(&mut xbuf) {
            Ok(Event::Start(e)) => match e.name().as_ref() {
                b"row" => {
                    let idx = attr_f64(&e, b"r").and_then(|v| {
                        let i = v - 1.0;
                        if i >= 0.0 {
                            Some(i as usize)
                        } else {
                            None
                        }
                    });
                    if let Some(i) = idx {
                        if i > r1 {
                            break 'events;
                        }
                        cur_row = Some(i);
                        cur_cells.clear();
                        row_visible = i >= r0;
                    } else {
                        cur_row = None;
                        row_visible = false;
                    }
                }
                b"c" => {
                    if let Some(row_idx) = cur_row {
                        if row_visible {
                            let kind = attr_value(&e, b"t").unwrap_or_else(|| "n".to_string());
                            let pos = attr_value(&e, b"r").and_then(|r| parse_ref(&r));
                            match pos {
                                Some((pr, pc)) if pr == row_idx && pc >= c0 && pc <= c1 => {
                                    cell = Some(CellParse::new(pr, pc, kind, styled_attr(&e)));
                                }
                                _ => cell = None,
                            }
                        } else {
                            cell = None;
                        }
                    } else {
                        cell = None;
                    }
                }
                b"v" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_v = true;
                    }
                }
                b"f" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_f = true;
                    }
                }
                b"is" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_is = true;
                    }
                }
                b"t" => {
                    if let Some(c) = cell.as_mut() {
                        if c.in_is {
                            c.in_t = true;
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.name().as_ref() {
                b"row" => {
                    if let Some(v) = attr_f64(&e, b"r") {
                        if v - 1.0 > r1 as f64 {
                            break 'events;
                        }
                    }
                }
                b"c" => {
                    if let Some(row_idx) = cur_row {
                        if row_visible {
                            let kind = attr_value(&e, b"t").unwrap_or_else(|| "n".to_string());
                            let pos = attr_value(&e, b"r").and_then(|r| parse_ref(&r));
                            if let Some((pr, pc)) = pos {
                                if pr == row_idx && pc >= c0 && pc <= c1 {
                                    let p = CellParse::new(pr, pc, kind, styled_attr(&e));
                                    cur_cells.push(raw_from_parse(p));
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::End(e)) => match e.name().as_ref() {
                b"t" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_t = false;
                    }
                }
                b"is" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_is = false;
                        c.in_t = false;
                    }
                }
                b"v" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_v = false;
                    }
                }
                b"f" => {
                    if let Some(c) = cell.as_mut() {
                        c.in_f = false;
                    }
                }
                b"c" => {
                    if let Some(p) = cell.take() {
                        cur_cells.push(raw_from_parse(p));
                    }
                }
                b"row" => {
                    if let Some(i) = cur_row {
                        if row_visible && !cur_cells.is_empty() {
                            rows.push(RawRow {
                                r: i,
                                cells: std::mem::take(&mut cur_cells),
                            });
                        }
                    }
                    cur_row = None;
                    row_visible = false;
                    cur_cells.clear();
                }
                _ => {}
            },
            Ok(Event::Text(t)) => {
                if let Some(c) = cell.as_mut() {
                    if c.in_v {
                        c.v.push_str(&text_of(&t));
                    } else if c.in_f {
                        c.f.push_str(&text_of(&t));
                    } else if c.in_is && c.in_t {
                        c.inline_text.push_str(&text_of(&t));
                    }
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if let Some(c) = cell.as_mut() {
                    if c.in_v {
                        c.v.push_str(&ref_text(&r));
                    } else if c.in_f {
                        c.f.push_str(&ref_text(&r));
                    } else if c.in_is && c.in_t {
                        c.inline_text.push_str(&ref_text(&r));
                    }
                }
            }
            Ok(Event::CData(c)) => {
                if let Some(cell_p) = cell.as_mut() {
                    if cell_p.in_v {
                        cell_p.v.push_str(&String::from_utf8_lossy(&c));
                    } else if cell_p.in_f {
                        cell_p.f.push_str(&String::from_utf8_lossy(&c));
                    } else if cell_p.in_is && cell_p.in_t {
                        cell_p.inline_text.push_str(&String::from_utf8_lossy(&c));
                    }
                }
            }
            Ok(Event::Eof) => break 'events,
            Err(e) => return Err(format!("sheet_decode: 这个文件解不开：{e}")),
            _ => {}
        }
        xbuf.clear();
    }
    Ok(RawWindow {
        rows,
        bytes: counting.get(),
        part_bytes,
    })
}

fn js_string_index(s: &str) -> Option<usize> {
    let t = s.trim();
    if t.is_empty() {
        return Some(0);
    }
    let n: f64 = t.parse().ok()?;
    if !n.is_finite() || n < 0.0 || n.fract() != 0.0 || n > 4_294_967_295.0 {
        return None;
    }
    Some(n as usize)
}

/// 给窗口内引用共享字符串的格子补上 st；遇到富文本返回 unsupported 让上层回退 TS。
pub fn read_window_raw(
    book: &mut Book,
    buf: &[u8],
    sheet: &str,
    r0: usize,
    r1: usize,
    c0: usize,
    c1: usize,
) -> Result<RawWindow> {
    let info = book
        .meta
        .sheets
        .iter()
        .find(|s| s.name == sheet)
        .ok_or_else(|| "sheet_missing: 找不到这张工作表".to_string())?;
    let tier = *book.tiers.get(sheet).unwrap_or(&info.tier);
    if tier == "none" {
        return Err("sheet_too_big: 这张表太大，不在这里滚".into());
    }
    let part = book
        .parts
        .get(sheet)
        .ok_or_else(|| "sheet_missing: 找不到这张工作表".to_string())?;
    let entry = book
        .dir
        .get(part)
        .cloned()
        .ok_or_else(|| "sheet_unsupported: 找不到工作表内容".to_string())?;
    let mut scan = scan_raw(buf, &entry, r0, r1, c0, c1)?;
    let needs_strings = scan
        .rows
        .iter()
        .flat_map(|r| r.cells.iter())
        .any(|c| c.k == "s" && c.cached);
    if needs_strings {
        if book.ensure_strings(buf) {
            return Err("unsupported:rich text".into());
        }
        let mut resolved: Vec<(usize, usize, String)> = Vec::new();
        for row in &scan.rows {
            for c in &row.cells {
                if c.k == "s" && c.cached {
                    if let Some(idx) = js_string_index(&c.v) {
                        if let Some(st) = book.strings().get(idx) {
                            resolved.push((c.r, c.c, st.clone()));
                        }
                    }
                }
            }
        }
        for (r, c, st) in resolved {
            if let Some(row) = scan.rows.iter_mut().find(|row| row.r == r) {
                if let Some(cell) = row.cells.iter_mut().find(|cell| cell.c == c) {
                    cell.st = Some(st);
                }
            }
        }
    }
    Ok(scan)
}

fn wire_from_raw(c: RawCell, strings: &[String]) -> Option<WireCell> {
    let raw_v = c.v.trim().to_string();
    let cached = !raw_v.is_empty();
    let mut decoded: Option<(&'static str, String, Option<f64>)> = None;
    match c.k.as_str() {
        "s" => {
            if cached {
                if let Ok(idx) = raw_v.parse::<usize>() {
                    if let Some(s) = strings.get(idx) {
                        decoded = Some(("s", s.clone(), None));
                    }
                }
            }
        }
        "inlineStr" => decoded = Some(("s", c.inline.clone(), None)),
        "str" => decoded = Some(("s", raw_v.clone(), None)),
        "b" => {
            decoded = Some((
                "b",
                if raw_v == "1" {
                    "TRUE".into()
                } else {
                    "FALSE".into()
                },
                None,
            ))
        }
        "e" => decoded = Some(("e", raw_v.clone(), None)),
        "d" => decoded = Some(("s", raw_v.clone(), None)),
        _ => {
            if cached {
                let num: f64 = raw_v.parse().unwrap_or(f64::NAN);
                let val = if num.is_finite() { Some(num) } else { None };
                decoded = Some(("n", raw_v.clone(), val));
            }
        }
    }
    let formula = c.f.trim().to_string();
    let has_formula = !formula.is_empty();
    let mut out = match decoded {
        Some((k, t, v)) => WireCell {
            r: c.r,
            c: c.c,
            k,
            t,
            v,
            f: None,
            no_cache: None,
        },
        None => {
            if has_formula {
                WireCell {
                    r: c.r,
                    c: c.c,
                    k: "n",
                    t: String::new(),
                    v: None,
                    f: None,
                    no_cache: None,
                }
            } else {
                return None;
            }
        }
    };
    if has_formula {
        out.f = Some(formula);
        if !cached {
            out.no_cache = Some(true);
        }
    }
    Some(out)
}

pub fn read_window(
    buf: &[u8],
    book: &mut Book,
    sheet: &str,
    r0: usize,
    r1: usize,
    c0: usize,
    c1: usize,
) -> Result<SheetWindow> {
    let info = book
        .meta
        .sheets
        .iter()
        .find(|s| s.name == sheet)
        .ok_or_else(|| "sheet_missing: 找不到这张工作表".to_string())?;
    let tier = *book.tiers.get(sheet).unwrap_or(&info.tier);
    if tier == "none" {
        return Err("sheet_too_big: 这张表太大，先用查找".into());
    }
    let part = book
        .parts
        .get(sheet)
        .ok_or_else(|| "sheet_missing: 找不到这张工作表".to_string())?;
    let entry = book
        .dir
        .get(part)
        .cloned()
        .ok_or_else(|| "sheet_unsupported: 找不到工作表内容".to_string())?;
    book.ensure_strings(buf);
    let scan = scan_raw(buf, &entry, r0, r1, c0, c1)?;
    let strings = book.strings();
    let mut rows = Vec::new();
    for rr in scan.rows {
        let cells: Vec<WireCell> = rr
            .cells
            .into_iter()
            .filter_map(|c| wire_from_raw(c, strings))
            .collect();
        if !cells.is_empty() {
            rows.push(WireRow { r: rr.r, cells });
        }
    }
    Ok(SheetWindow {
        sheet: sheet.to_string(),
        r0,
        r1,
        c0,
        c1,
        rows,
        bytes: scan.bytes,
        part_bytes: scan.part_bytes,
    })
}
