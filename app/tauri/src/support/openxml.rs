//! 离线生成服务报告、演示文稿及其 OpenXML / STORE ZIP 部件。

use std::fmt::Write;

use crate::support::commands::{
    PptExportRequest, REPORT_DEMO, REPORT_SAFETY, SIGN_LINE, ServiceReportExport,
};

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

const DOCUMENT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:after="90" w:line="300" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportTitle">
    <w:name w:val="Report Title"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:after="180"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="203753"/><w:sz w:val="40"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportHeading">
    <w:name w:val="Report Heading"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="220" w:after="90"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="203753"/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportNotice">
    <w:name w:val="Report Notice"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:shd w:val="clear" w:fill="FFF0D9"/><w:spacing w:before="120" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="982819"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportMeta">
    <w:name w:val="Report Meta"/><w:basedOn w:val="Normal"/>
    <w:rPr><w:color w:val="5B6675"/><w:sz w:val="18"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportCell">
    <w:name w:val="Report Cell"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="40" w:after="40" w:line="264" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ReportLabel">
    <w:name w:val="Report Label"/><w:basedOn w:val="ReportCell"/>
    <w:rPr><w:b/><w:color w:val="203753"/></w:rPr>
  </w:style>
</w:styles>"#;

/// ZIP32 超出容量时返回空字节串，由导出命令报告错误。
pub(crate) fn build_report_docx(report: &ServiceReportExport) -> Vec<u8> {
    let document = render_document(report);
    let footer = render_footer(report);
    store_zip(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("word/_rels/document.xml.rels", DOCUMENT_RELS.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/footer1.xml", footer.as_bytes()),
        ("word/styles.xml", STYLES.as_bytes()),
    ])
    .unwrap_or_default()
}

const PAGE_WIDTH: usize = 9866;
const LABEL_FILL: &str = "EEF2F8";

fn render_document(report: &ServiceReportExport) -> String {
    let mut xml = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>"#,
    );
    paragraph(&mut xml, &report.kicker(), Some("ReportMeta"));
    paragraph(&mut xml, report.title.trim(), Some("ReportTitle"));
    if report.is_demo {
        paragraph(&mut xml, REPORT_DEMO, Some("ReportNotice"));
    }

    if !report.info.is_empty() {
        heading(&mut xml, "基本信息");
        start_table(&mut xml, &[1500, 3433, 1500, 3433]);
        for pair in report.info.chunks(2) {
            xml.push_str("<w:tr><w:trPr><w:cantSplit/></w:trPr>");
            for index in 0..2 {
                let (label, value) = pair
                    .get(index)
                    .map_or(("", ""), |(label, value)| (label, value));
                table_cell(&mut xml, label, true);
                table_cell(&mut xml, value, false);
            }
            xml.push_str("</w:tr>");
        }
        xml.push_str("</w:tbl>");
    }

    for section in &report.sections {
        heading(&mut xml, &section.title);
        if !section.body.is_empty() {
            paragraph(&mut xml, &section.body, None);
        }
        let Some(table) = &section.table else {
            continue;
        };
        start_table(
            &mut xml,
            &column_widths(&table.columns, &table.rows, PAGE_WIDTH),
        );
        table_row(&mut xml, &table.columns, table.columns.len(), true);
        for row in &table.rows {
            table_row(&mut xml, row, table.columns.len(), false);
        }
        xml.push_str("</w:tbl>");
    }

    if !report.basis_lines.is_empty() {
        heading(&mut xml, "手册出处");
        for (index, basis) in report.basis_lines.iter().enumerate() {
            paragraph(&mut xml, &format!("{}. {basis}", index + 1), None);
        }
    }
    heading(&mut xml, "安全提示与核对");
    paragraph(&mut xml, REPORT_SAFETY, Some("ReportNotice"));

    if !report.signers.is_empty() {
        heading(&mut xml, "签字确认");
        start_table(
            &mut xml,
            &vec![PAGE_WIDTH / report.signers.len(); report.signers.len()],
        );
        let cells: Vec<_> = report
            .signers
            .iter()
            .map(|signer| format!("{signer}：{SIGN_LINE}\n\n日期：{SIGN_LINE}"))
            .collect();
        table_row(&mut xml, &cells, cells.len(), false);
        xml.push_str("</w:tbl>");
    }
    paragraph(&mut xml, &report.pack_line, Some("ReportMeta"));
    xml.push_str(
        r#"<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/>
<w:pgMar w:top="1020" w:right="1020" w:bottom="1020" w:left="1020" w:header="720" w:footer="560" w:gutter="0"/>
</w:sectPr></w:body></w:document>"#,
    );
    xml
}

fn render_footer(report: &ServiceReportExport) -> String {
    let mut xml = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:pStyle w:val="ReportMeta"/><w:tabs><w:tab w:val="right" w:pos="9866"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">"#,
    );
    push_escaped(&mut xml, report.title.trim());
    xml.push_str(r#"</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">第 </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> / </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>"#);
    xml
}

/// 文字的估算宽度，一个汉字记 1。
fn units(text: &str) -> f32 {
    text.chars()
        .map(|c| if c.is_ascii() { 0.56 } else { 1.0 })
        .sum()
}

/// 按内容长短分配列宽，窄列保留基本宽度。
fn column_widths(columns: &[String], rows: &[Vec<String>], total: usize) -> Vec<usize> {
    let weights: Vec<f32> = columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            rows.iter()
                .filter_map(|row| row.get(index))
                .chain([column])
                .flat_map(|cell| cell.lines())
                .map(units)
                .fold(4.0, f32::max)
                .min(20.0)
        })
        .collect();
    let sum: f32 = weights.iter().sum();
    weights
        .iter()
        .map(|weight| (total as f32 * weight / sum) as usize)
        .collect()
}

fn heading(xml: &mut String, text: &str) {
    paragraph(xml, text, Some("ReportHeading"));
}

fn paragraph(xml: &mut String, text: &str, style: Option<&str>) {
    xml.push_str("<w:p>");
    if let Some(style) = style {
        // 样式 ID 只从本模块定义的固定值传入。
        let _ = write!(xml, r#"<w:pPr><w:pStyle w:val="{style}"/></w:pPr>"#);
    }
    xml.push_str(r#"<w:r><w:t xml:space="preserve">"#);
    for c in text.replace("\r\n", "\n").chars() {
        match c {
            '\n' | '\r' => xml.push_str(r#"</w:t><w:br/><w:t xml:space="preserve">"#),
            '\t' => xml.push_str(r#"</w:t><w:tab/><w:t xml:space="preserve">"#),
            _ => push_xml_char(xml, c),
        }
    }
    xml.push_str("</w:t></w:r></w:p>");
}

fn push_xml_char(xml: &mut String, c: char) {
    match c {
        '\t' | '\n' | '\r' => xml.push(c),
        '&' => xml.push_str("&amp;"),
        '<' => xml.push_str("&lt;"),
        '>' => xml.push_str("&gt;"),
        '"' => xml.push_str("&quot;"),
        '\'' => xml.push_str("&apos;"),
        // XML 1.0 不允许写入这些字符，即使用数字实体也不行。
        '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => xml.push('\u{fffd}'),
        _ => xml.push(c),
    }
}

fn push_escaped(xml: &mut String, text: &str) {
    for c in text.chars() {
        push_xml_char(xml, c);
    }
}

fn start_table(xml: &mut String, widths: &[usize]) {
    let width: usize = widths.iter().sum();
    let _ = write!(
        xml,
        r#"<w:tbl><w:tblPr><w:tblW w:w="{width}" w:type="dxa"/><w:tblBorders>"#
    );
    for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let _ = write!(
            xml,
            r#"<w:{edge} w:val="single" w:sz="4" w:color="CCD5E0"/>"#
        );
    }
    xml.push_str(r#"</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>"#);
    for width in widths {
        let _ = write!(xml, r#"<w:gridCol w:w="{width}"/>"#);
    }
    xml.push_str("</w:tblGrid>");
}

fn table_cell(xml: &mut String, text: &str, label: bool) {
    xml.push_str("<w:tc>");
    xml.push_str("<w:tcPr>");
    if label {
        let _ = write!(
            xml,
            r#"<w:shd w:val="clear" w:color="auto" w:fill="{LABEL_FILL}"/>"#
        );
    }
    xml.push_str(r#"<w:vAlign w:val="center"/></w:tcPr>"#);
    let style = if label { "ReportLabel" } else { "ReportCell" };
    paragraph(xml, text, Some(style));
    xml.push_str("</w:tc>");
}

fn table_row(xml: &mut String, cells: &[String], columns: usize, header: bool) {
    xml.push_str("<w:tr><w:trPr><w:cantSplit/>");
    if header {
        xml.push_str("<w:tblHeader/>");
    }
    xml.push_str("</w:trPr>");
    for index in 0..columns {
        table_cell(xml, cells.get(index).map_or("", String::as_str), header);
    }
    xml.push_str("</w:tr>");
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let polynomial = if crc & 1 == 1 { 0xedb8_8320 } else { 0 };
            crc = (crc >> 1) ^ polynomial;
        }
    }
    !crc
}

fn put_u16(output: &mut Vec<u8>, value: u16) {
    output.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(output: &mut Vec<u8>, value: u32) {
    output.extend_from_slice(&value.to_le_bytes());
}

/// 用 ZIP32 的 STORE 方法保存多个 UTF-8 路径的部件。
fn store_zip(entries: &[(&str, &[u8])]) -> Option<Vec<u8>> {
    const UTF8_FLAG: u16 = 1 << 11;
    const STORE: u16 = 0;
    const DOS_DATE: u16 = 0x0021; // 1980-01-01
    const VERSION: u16 = 20;

    let count = u16::try_from(entries.len())
        .ok()
        .filter(|&n| n < u16::MAX)?;
    let mut zip = Vec::new();
    let mut directory = Vec::new();
    for &(name, data) in entries {
        let name_len = u16::try_from(name.len()).ok()?;
        let size = u32::try_from(data.len()).ok().filter(|&n| n < u32::MAX)?;
        let offset = u32::try_from(zip.len()).ok().filter(|&n| n < u32::MAX)?;

        zip.extend_from_slice(b"PK\x03\x04");
        let shared_fields = zip.len();
        put_u16(&mut zip, VERSION);
        put_u16(&mut zip, UTF8_FLAG);
        put_u16(&mut zip, STORE);
        put_u16(&mut zip, 0); // DOS 时间 00:00:00
        put_u16(&mut zip, DOS_DATE);
        put_u32(&mut zip, crc32(data));
        put_u32(&mut zip, size); // 压缩后大小
        put_u32(&mut zip, size); // 原始大小
        put_u16(&mut zip, name_len);
        put_u16(&mut zip, 0); // 扩展字段长度

        directory.extend_from_slice(b"PK\x01\x02");
        put_u16(&mut directory, VERSION); // 创建版本，宿主系统为 DOS
        directory.extend_from_slice(&zip[shared_fields..]);
        put_u16(&mut directory, 0); // 注释长度
        put_u16(&mut directory, 0); // 起始磁盘
        put_u16(&mut directory, 0); // 内部文件属性
        put_u32(&mut directory, 0); // 外部文件属性
        put_u32(&mut directory, offset);
        directory.extend_from_slice(name.as_bytes());

        zip.extend_from_slice(name.as_bytes());
        zip.extend_from_slice(data);
    }

    let directory_offset = u32::try_from(zip.len()).ok().filter(|&n| n < u32::MAX)?;
    let directory_size = u32::try_from(directory.len())
        .ok()
        .filter(|&n| n < u32::MAX)?;
    zip.extend_from_slice(&directory);
    zip.extend_from_slice(b"PK\x05\x06");
    put_u16(&mut zip, 0); // 当前磁盘
    put_u16(&mut zip, 0); // 目录起始磁盘
    put_u16(&mut zip, count); // 当前磁盘的目录条数
    put_u16(&mut zip, count); // 全部目录条数
    put_u32(&mut zip, directory_size);
    put_u32(&mut zip, directory_offset);
    put_u16(&mut zip, 0); // 注释长度
    Some(zip)
}

const XML_DECL: &str = r#"<?xml version="1.0" encoding="UTF-8"?>"#;
const PRESENTATION_NS: &str = r#"xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
const GROUP_SHAPE: &str = r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>"#;
const COLOR_MAP: &str = r#"<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>"#;
const MASTER_COLORS: &str = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
const PPT_DEMO: &str = "演示数据";

struct Palette {
    background: &'static str,
    surface: &'static str,
    ink: &'static str,
    muted: &'static str,
    accent: &'static str,
    warning: &'static str,
}

fn slide_palette(theme: &str) -> Palette {
    match theme {
        "dark" => Palette {
            background: "141C2C",
            surface: "25324A",
            ink: "F3F6FD",
            muted: "B4C1DA",
            accent: "9AB9FF",
            warning: "FFD795",
        },
        "paper" => Palette {
            background: "F8F4EA",
            surface: "EEE7D9",
            ink: "282520",
            muted: "675C4E",
            accent: "864827",
            warning: "9C3828",
        },
        _ => Palette {
            background: "F3F7FF",
            surface: "E3EDFF",
            ink: "152644",
            muted: "4B5E7D",
            accent: "254EAA",
            warning: "9B371F",
        },
    }
}

fn relationships(entries: &[(&str, &str)]) -> String {
    let mut xml = format!(
        r#"{XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#
    );
    for (index, (kind, target)) in entries.iter().enumerate() {
        let _ = write!(
            xml,
            r#"<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{target}"/>"#,
            index + 1,
        );
    }
    xml.push_str("</Relationships>");
    xml
}

fn ppt_theme(palette: &Palette) -> String {
    let mut xml = format!(
        r#"{XML_DECL}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="技术支持平台"><a:themeElements><a:clrScheme name="技术支持平台">"#
    );
    for (name, color) in [
        ("dk1", palette.ink),
        ("lt1", palette.background),
        ("dk2", palette.muted),
        ("lt2", palette.surface),
        ("accent1", palette.accent),
        ("accent2", "23816F"),
        ("accent3", "B56330"),
        ("accent4", "7055A0"),
        ("accent5", "537CA1"),
        ("accent6", "93664F"),
        ("hlink", palette.accent),
        ("folHlink", "7055A0"),
    ] {
        let _ = write!(xml, r#"<a:{name}><a:srgbClr val="{color}"/></a:{name}>"#);
    }
    let fonts =
        r#"<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>"#;
    let fill = r#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#;
    let line = format!(r#"<a:ln w="12700">{fill}<a:prstDash val="solid"/></a:ln>"#);
    let effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
    let _ = write!(
        xml,
        r#"</a:clrScheme><a:fontScheme name="系统字体"><a:majorFont>{fonts}</a:majorFont><a:minorFont>{fonts}</a:minorFont></a:fontScheme><a:fmtScheme name="默认"><a:fillStyleLst>{}</a:fillStyleLst><a:lnStyleLst>{}</a:lnStyleLst><a:effectStyleLst>{}</a:effectStyleLst><a:bgFillStyleLst>{}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#,
        fill.repeat(3),
        line.repeat(3),
        effect.repeat(3),
        fill.repeat(3),
    );
    xml
}

/// 生成由原生文字形状组成的 16:9 演示文稿，超出 ZIP32 限制时返回空。
pub(crate) fn build_slides_pptx(req: &PptExportRequest) -> Vec<u8> {
    let count = req.slides.len();
    // 每页有两个 ZIP 部件，另有固定部件。
    if count == 0 || count > 32_760 {
        return Vec::new();
    }
    let palette = slide_palette(&req.theme);
    let mut types = format!(
        r#"{XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#,
    );
    for (part, kind) in [
        ("presentation", "presentationml.presentation.main"),
        ("presProps", "presentationml.presProps"),
        ("slideLayouts/slideLayout1", "presentationml.slideLayout"),
        ("slideMasters/slideMaster1", "presentationml.slideMaster"),
        ("theme/theme1", "theme"),
    ] {
        let _ = write!(
            types,
            r#"<Override PartName="/ppt/{part}.xml" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>"#
        );
    }
    let mut presentation = format!(
        r#"{XML_DECL}<p:presentation {PRESENTATION_NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>"#,
    );
    let mut slide_targets = Vec::with_capacity(count);
    let mut parts = Vec::with_capacity(11 + 2 * count);
    for (index, slide) in req.slides.iter().enumerate() {
        let page = index + 1;
        let _ = write!(
            types,
            r#"<Override PartName="/ppt/slides/slide{page}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#,
        );
        let _ = write!(
            presentation,
            r#"<p:sldId id="{}" r:id="rId{}"/>"#,
            256 + index,
            3 + index
        );
        slide_targets.push(format!("slides/slide{page}.xml"));
        parts.push((
            format!("ppt/slides/slide{page}.xml"),
            render_ppt_slide(req, slide, page, &palette),
        ));
        parts.push((
            format!("ppt/slides/_rels/slide{page}.xml.rels"),
            relationships(&[("slideLayout", "../slideLayouts/slideLayout1.xml")]),
        ));
    }
    types.push_str("</Types>");
    presentation.push_str(r#"</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#);

    let mut presentation_rels = vec![
        ("slideMaster", "slideMasters/slideMaster1.xml"),
        ("presProps", "presProps.xml"),
    ];
    presentation_rels.extend(
        slide_targets
            .iter()
            .map(|target| ("slide", target.as_str())),
    );
    let empty_slide = format!("<p:cSld><p:spTree>{GROUP_SHAPE}</p:spTree></p:cSld>");
    parts.extend([
        ("[Content_Types].xml".into(), types),
        ("_rels/.rels".into(), relationships(&[("officeDocument", "ppt/presentation.xml")])),
        ("ppt/presentation.xml".into(), presentation),
        ("ppt/_rels/presentation.xml.rels".into(), relationships(&presentation_rels)),
        ("ppt/presProps.xml".into(), format!("{XML_DECL}<p:presentationPr {PRESENTATION_NS}/>")),
        (
            "ppt/slideMasters/slideMaster1.xml".into(),
            format!(r#"{XML_DECL}<p:sldMaster {PRESENTATION_NS}>{empty_slide}{COLOR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>"#),
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),
            relationships(&[("slideLayout", "../slideLayouts/slideLayout1.xml"), ("theme", "../theme/theme1.xml")]),
        ),
        (
            "ppt/slideLayouts/slideLayout1.xml".into(),
            format!(r#"{XML_DECL}<p:sldLayout {PRESENTATION_NS} type="blank" preserve="1">{empty_slide}{MASTER_COLORS}</p:sldLayout>"#),
        ),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),
            relationships(&[("slideMaster", "../slideMasters/slideMaster1.xml")]),
        ),
        ("ppt/theme/theme1.xml".into(), ppt_theme(&palette)),
    ]);
    let entries: Vec<_> = parts
        .iter()
        .map(|(path, xml)| (path.as_str(), xml.as_bytes()))
        .collect();
    store_zip(&entries).unwrap_or_default()
}

struct SlideShapes {
    xml: String,
    next_id: u32,
    /// 没有副标题时正文整体上移的距离。
    lift: usize,
}

impl SlideShapes {
    fn place(&self, [x, y, w, h]: [usize; 4]) -> [usize; 4] {
        [x, y.saturating_sub(self.lift), w, h].map(|unit| unit * 12_700)
    }

    fn text(
        &mut self,
        bounds: [usize; 4],
        lines: &[&str],
        size_pt: u32,
        color: &str,
        bold: bool,
        surface: Option<&str>,
        bullets: bool,
    ) {
        if lines.is_empty() {
            return;
        }
        // 以 960×540 的排版网格标注位置，每个单元对应一点。
        let [x, y, w, h] = self.place(bounds);
        let id = self.next_id;
        self.next_id += 1;
        let font_size = size_pt * 100;
        let _ = write!(
            self.xml,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="文本 {id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#,
        );
        let (inset, anchor) = if let Some(fill) = surface {
            let _ = write!(
                self.xml,
                r#"<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill>"#
            );
            (152_400, "ctr")
        } else {
            self.xml.push_str("<a:noFill/>");
            (0, "t")
        };
        let _ = write!(
            self.xml,
            r#"<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr lIns="{inset}" tIns="{inset}" rIns="{inset}" bIns="{inset}" anchor="{anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>"#,
        );
        let run_properties = format!(
            r#"<a:rPr lang="zh-CN" sz="{font_size}" b="{}"><a:solidFill><a:srgbClr val="{color}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:rPr>"#,
            u8::from(bold),
        );
        for line in lines {
            self.xml.push_str("<a:p>");
            if bullets {
                self.xml.push_str(r#"<a:pPr marL="259080" indent="-228600"><a:spcAft><a:spcPts val="750"/></a:spcAft><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>"#);
            }
            for (i, subline) in line.replace("\r\n", "\n").split(['\n', '\r']).enumerate() {
                if i > 0 {
                    self.xml.push_str("<a:br/>");
                }
                let _ = write!(self.xml, "<a:r>{run_properties}<a:t>");
                push_escaped(&mut self.xml, subline);
                self.xml.push_str("</a:t></a:r>");
            }
            self.xml.push_str("</a:p>");
        }
        self.xml.push_str("</p:txBody></p:sp>");
    }

    fn rect(&mut self, bounds: [usize; 4], fill: &str) {
        let [x, y, w, h] = self.place(bounds);
        let id = self.next_id;
        self.next_id += 1;
        let _ = write!(
            self.xml,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="形状 {id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="{fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>"#,
        );
    }

    /// PowerPoint 原生表格，首行作为表头。
    fn table(&mut self, rows: &[Vec<String>], palette: &Palette) {
        let Some(columns) = rows.iter().map(Vec::len).max() else {
            return;
        };
        let mut header = rows[0].clone();
        header.resize(columns, String::new());
        let widths = column_widths(&header, &rows[1..], 856);
        let height_at = |row: &[String], size: f32| {
            let lines = row
                .iter()
                .zip(&widths)
                .map(|(cell, &width)| (units(cell) * size / (width as f32 - 16.0)).ceil())
                .fold(1.0, f32::max);
            lines * size * 1.25 + 12.0
        };
        let size = [16.0, 14.0, 12.0, 10.5]
            .into_iter()
            .find(|&size| rows.iter().map(|row| height_at(row, size)).sum::<f32>() <= 306.0)
            .unwrap_or(9.0);
        let heights: Vec<_> = rows
            .iter()
            .map(|row| height_at(row, size) as usize)
            .collect();
        let id = self.next_id;
        self.next_id += 1;
        let _ = write!(
            self.xml,
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{id}" name="表格 {id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>"#,
            52 * 12_700,
            (184 - self.lift) * 12_700,
            widths.iter().sum::<usize>() * 12_700,
            heights.iter().sum::<usize>() * 12_700,
        );
        for width in &widths {
            let _ = write!(self.xml, r#"<a:gridCol w="{}"/>"#, width * 12_700);
        }
        self.xml.push_str("</a:tblGrid>");
        for (index, (row, height)) in rows.iter().zip(&heights).enumerate() {
            let _ = write!(self.xml, r#"<a:tr h="{}">"#, height * 12_700);
            let (fill, color, bold) = match index {
                0 => (palette.accent, palette.background, 1),
                n if n % 2 == 0 => (palette.surface, palette.ink, 0),
                _ => (palette.background, palette.ink, 0),
            };
            for column in 0..columns {
                let _ = write!(
                    self.xml,
                    r#"<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="{}" b="{bold}"><a:solidFill><a:srgbClr val="{color}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>"#,
                    (size * 100.0) as u32,
                );
                push_escaped(&mut self.xml, row.get(column).map_or("", String::as_str));
                let _ = write!(
                    self.xml,
                    r#"</a:t></a:r></a:p></a:txBody><a:tcPr marL="101600" marR="101600" marT="76200" marB="76200" anchor="ctr">{NO_LINES}<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill></a:tcPr></a:tc>"#
                );
            }
            self.xml.push_str("</a:tr>");
        }
        self.xml
            .push_str("</a:tbl></a:graphicData></a:graphic></p:graphicFrame>");
    }
}

/// 表格靠底色区分行，不画框线。
const NO_LINES: &str = r#"<a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT><a:lnB w="0"><a:noFill/></a:lnB>"#;

/// 正文过长时的四级字号。预览、HTML 和 PPTX 使用同一组比例。
const FIT: [f32; 4] = [1.0, 0.85, 0.72, 0.6];

fn fit_level(lines: &[&str], width: f32, height: f32, size: f32, gap: f32) -> usize {
    FIT.iter()
        .position(|scale| {
            let size = size * scale;
            let total: f32 = lines
                .iter()
                .map(|line| {
                    let rows: f32 = line
                        .split('\n')
                        .map(|part| (units(part) * size / width).ceil().max(1.0))
                        .sum();
                    rows * size * 1.3 + gap
                })
                .sum();
            total <= height
        })
        .unwrap_or(3)
}

/// 以竖线分列，中文竖线同样有效。
fn cells(line: &str) -> Vec<String> {
    line.split(['|', '｜'])
        .map(|cell| cell.trim().to_owned())
        .collect()
}

/// “名称 | 内容”，没有竖线时只有名称。
fn pair(line: &str) -> (&str, &str) {
    line.split_once(['|', '｜'])
        .map_or((line.trim(), ""), |(left, right)| {
            (left.trim(), right.trim())
        })
}

fn chart_items(lines: &[String]) -> Vec<(&str, f32)> {
    lines
        .iter()
        .filter_map(|line| {
            let (label, value) = pair(line);
            let value: f32 = value.parse().ok()?;
            (value.is_finite() && value >= 0.0).then_some((label, value))
        })
        .take(12)
        .collect()
}

/// 对比页用单独一行的 --- 分栏，没有分隔行时平分。
fn compare_columns(lines: &[String]) -> [&[String]; 2] {
    if let Some(at) = lines.iter().position(|line| line.trim() == "---") {
        return [&lines[..at], &lines[at + 1..]];
    }
    let (left, right) = lines.split_at(lines.len().div_ceil(2));
    [left, right]
}

/// 栏标题写成“# 标题”，只认第一行。
fn column_heading(lines: &[String]) -> (Option<&str>, &[String]) {
    match lines.split_first() {
        Some((first, rest)) if first.trim_start().starts_with("# ") => {
            (Some(first.trim_start()[2..].trim()), rest)
        }
        _ => (None, lines),
    }
}

fn render_ppt_slide(
    req: &PptExportRequest,
    slide: &crate::support::commands::PptSlideDto,
    page: usize,
    palette: &Palette,
) -> String {
    let layout = slide.layout_name();
    let cover = layout == "cover" || layout == "section";
    let mut shapes = SlideShapes {
        xml: format!(
            r#"{XML_DECL}<p:sld {PRESENTATION_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>{GROUP_SHAPE}"#,
            palette.background,
        ),
        next_id: 2,
        lift: 0,
    };
    if cover {
        shapes.rect([0, 0, 18, 540], palette.accent);
    } else {
        shapes.rect([52, 50, 44, 4], palette.accent);
    }
    let title = if layout == "cover" && slide.title.trim().is_empty() {
        req.title.trim()
    } else {
        &slide.title
    };
    let (heading_y, title_height, title_pt) = if cover { (150, 110, 46) } else { (62, 66, 30) };
    let kicker = if layout == "cover" {
        "技术支持平台"
    } else {
        req.title.trim()
    };
    shapes.text(
        [52, 26, 690, 22],
        &[kicker],
        14,
        palette.muted,
        false,
        None,
        false,
    );
    if req.is_demo {
        shapes.text(
            [815, 26, 96, 22],
            &[PPT_DEMO],
            15,
            palette.warning,
            true,
            None,
            false,
        );
    }
    shapes.text(
        [52, heading_y, 856, title_height],
        &[title],
        title_pt,
        palette.accent,
        true,
        None,
        false,
    );
    if slide.subtitle.trim().is_empty() {
        shapes.lift = if cover { 0 } else { 44 };
    } else {
        shapes.text(
            [52, heading_y + title_height, 856, 53],
            &[&slide.subtitle],
            20,
            palette.muted,
            false,
            None,
            false,
        );
    }

    let items: Vec<_> = slide.bullets.iter().map(String::as_str).collect();
    match layout {
        "metrics" => {
            let columns = items.len().clamp(1, 3);
            let rows = items.len().div_ceil(columns).max(1);
            let row_height = (307 / rows).max(1);
            let column_width = 858 / columns;
            for (i, item) in items.iter().enumerate() {
                let (label, value) = pair(item);
                let [x, y, w, h] = [
                    52 + (i % columns) * column_width,
                    187 + (i / columns) * row_height,
                    column_width - 12,
                    row_height.saturating_sub(10).max(1),
                ];
                if value.is_empty() {
                    let surface = Some(palette.surface);
                    shapes.text([x, y, w, h], &[item], 23, palette.ink, true, surface, false);
                    continue;
                }
                shapes.rect([x, y, w, h], palette.surface);
                let x = x + 16;
                let w = w.saturating_sub(32);
                let top = y + h.saturating_sub(78) / 2;
                let size = if units(value) > 8.0 { 22 } else { 36 };
                let accent = palette.accent;
                shapes.text([x, top, w, 48], &[value], size, accent, true, None, false);
                let label_box = [x, top + 50, w, 28];
                shapes.text(label_box, &[label], 16, palette.muted, false, None, false);
            }
        }
        "compare" => {
            for (x, column) in [52, 490].into_iter().zip(compare_columns(&slide.bullets)) {
                if column.is_empty() {
                    continue;
                }
                shapes.rect([x, 187, 418, 300], palette.surface);
                let (heading, lines) = column_heading(column);
                let mut top = 203;
                if let Some(heading) = heading {
                    let bounds = [x + 18, top, 382, 28];
                    shapes.text(bounds, &[heading], 20, palette.accent, true, None, false);
                    top += 38;
                }
                let lines: Vec<_> = lines.iter().map(String::as_str).collect();
                let height = 475 - top;
                let level = fit_level(&lines, 356.0, height as f32, 19.0, 8.0);
                let size = (19.0 * FIT[level]) as u32;
                let bounds = [x + 18, top, 382, height];
                shapes.text(bounds, &lines, size, palette.ink, false, None, true);
            }
        }
        "table" => {
            let rows: Vec<_> = slide.bullets.iter().map(|line| cells(line)).collect();
            shapes.table(&rows, palette);
        }
        "chart" => {
            let bars = chart_items(&slide.bullets);
            let peak = bars.iter().map(|(_, value)| *value).fold(0.0, f32::max);
            let height = (300 / bars.len().max(1)).min(46);
            let bar = height.saturating_sub(8).clamp(12, 24);
            let size = if height > 30 { 17 } else { 14 };
            for (i, (label, value)) in bars.iter().enumerate() {
                let y = 190 + i * height;
                let width = if peak > 0.0 { 520.0 * value / peak } else { 0.0 } as usize;
                let ink = palette.ink;
                shapes.text([52, y, 220, bar], &[label], size, ink, false, None, false);
                shapes.rect([284, y, width.max(2), bar], palette.accent);
                let value = value.to_string();
                let bounds = [292 + width, y, 100, bar];
                shapes.text(bounds, &[&value], size, ink, true, None, false);
            }
        }
        "steps" => {
            let height = (300 / items.len().max(1)).min(62);
            let row = height.saturating_sub(8).max(1);
            let size = if height >= 46 { 19 } else { 14 };
            let line = size as usize + 8;
            for (i, item) in items.iter().enumerate() {
                let y = 187 + i * height;
                let (name, detail) = pair(item);
                shapes.rect([52, y, 856, row], palette.surface);
                shapes.rect([52, y, 5, row], palette.accent);
                let top = y + row.saturating_sub(line) / 2;
                let number = (i + 1).to_string();
                let accent = palette.accent;
                shapes.text([72, top, 34, line], &[&number], size, accent, true, None, false);
                let width = if detail.is_empty() { 784 } else { 236 };
                let ink = palette.ink;
                shapes.text([108, top, width, line], &[name], size, ink, true, None, false);
                if detail.is_empty() {
                    continue;
                }
                let level = fit_level(&[detail], 540.0, row as f32, size as f32, 0.0);
                let size = size as f32 * FIT[level];
                let rows = (units(detail) * size / 540.0).ceil().max(1.0);
                let text = ((rows * size * 1.3) as usize + 2).min(row);
                let bounds = [352, y + (row - text) / 2, 544, text];
                shapes.text(bounds, &[detail], size as u32, ink, false, None, false);
            }
        }
        _ => {
            let y = if cover { 330 } else { 186 };
            let level = fit_level(&items, 830.0, (486 - y) as f32, 21.0, 8.0);
            shapes.text(
                [52, y, 856, 486 - y],
                &items,
                (21.0 * FIT[level]) as u32,
                palette.ink,
                false,
                None,
                true,
            );
        }
    }
    shapes.lift = 0;
    shapes.text(
        [52, 502, 740, 24],
        &[&slide.meta],
        13,
        palette.muted,
        false,
        None,
        false,
    );
    shapes.text(
        [832, 502, 80, 24],
        &[&format!("{page} / {}", req.slides.len())],
        13,
        palette.accent,
        true,
        None,
        false,
    );
    let _ = write!(shapes.xml, "</p:spTree></p:cSld>{MASTER_COLORS}</p:sld>");
    shapes.xml
}

// 样式和脚本均为固定内容，修改后同步更新对应的 SHA-256 Base64 值。
const HTML_STYLE_HASH: &str = "MzPmm0jTsdP/cenR6djUI6QfcKjXFjjqRZtuOEPvZhw=";
const HTML_STYLE: &str = r#":root{color-scheme:dark;background:#111827;font-family:"Microsoft YaHei",Arial,sans-serif}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center}
main{width:min(100vw,177.7778dvh);container-type:inline-size}
.slide{color-scheme:light;--bg:#f3f7ff;--surface:#e3edff;--ink:#152644;--muted:#4b5e7d;--accent:#254eaa;--warn:#9b371f;position:relative;aspect-ratio:16/9;padding:2.6cqw 5.4cqw 1.8cqw;display:grid;grid-template-rows:auto auto minmax(0,1fr) auto;gap:1cqw;color:var(--ink);background:var(--bg)}
[hidden]{display:none!important}
.dark .slide{color-scheme:dark;--bg:#141c2c;--surface:#25324a;--ink:#f3f6fd;--muted:#b4c1da;--accent:#9ab9ff;--warn:#ffd795}
.paper .slide{--bg:#f8f4ea;--surface:#eee7d9;--ink:#282520;--muted:#675c4e;--accent:#864827;--warn:#9c3828}
.slide-top,footer{display:flex;justify-content:space-between;align-items:baseline;gap:1.4cqw;color:var(--muted);font-size:1.45cqw;min-width:0}
.kicker,.meta,.slide-title,.subtitle,.points li{white-space:pre-wrap;overflow-wrap:anywhere}
.kicker,.meta{max-height:3.7cqw;overflow:auto}
.page-number,.demo{white-space:nowrap;font-weight:700;color:var(--accent)}
.demo{color:var(--warn)}
.slide-head{margin-top:.6cqw;max-height:15cqw;overflow:auto}
.slide-title{font-size:3.6cqw;line-height:1.12;font-weight:700;color:var(--accent);margin:0}
.subtitle{font-size:2.05cqw;color:var(--muted);margin:.65cqw 0 0}
.slide-body{overflow:auto;min-width:0}
.points{margin:.4cqw 0 0;padding-left:2.5cqw;font-size:2.25cqw;line-height:1.36}
.points li+li{margin-top:.7cqw}
.cover .slide-head{margin-top:5.8cqw;max-height:19cqw}
.cover .slide-title{font-size:5.2cqw}
.metrics .points{display:grid;grid-template-columns:repeat(auto-fit,minmax(25cqw,1fr));gap:1.2cqw;list-style:none;padding:0}
.metrics li{display:flex;align-items:center;min-height:7cqw;background:var(--surface);padding:1.5cqw;font-weight:700}
.metrics li+li{margin-top:0}
.comparison{display:grid;grid-template-columns:1fr 1fr;gap:1.6cqw}
.comparison>div{background:var(--surface);min-width:0;padding:1.4cqw}
.comparison h2{margin:0 0 .6cqw;font-size:2.1cqw;color:var(--accent)}
.comparison .points{font-size:2cqw}
.slide::before{content:"";position:absolute;left:5.4cqw;top:5.3cqw;width:4.6cqw;height:.42cqw;background:var(--accent)}
.slide:is(.cover,.section)::before{inset:0 auto 0 0;width:1.9cqw;height:auto}
.section .slide-head{margin-top:10cqw;max-height:22cqw}
.section .slide-title{font-size:4.8cqw}
.metrics li:has(strong){flex-direction:column;align-items:flex-start;justify-content:center;font-weight:400;font-size:1.7cqw;color:var(--muted)}
.metrics strong{font-size:3.8cqw;line-height:1.15;color:var(--accent)}
table{width:100%;border-collapse:collapse;font-size:1.7cqw;line-height:1.3}
th,td{padding:.7cqw 1cqw;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere}
th{background:var(--accent);color:var(--bg)}
tr:nth-child(odd) td{background:var(--surface)}
.chart{display:grid;grid-template-columns:22cqw 1fr;gap:.9cqw 1.2cqw;align-items:center;font-size:1.75cqw;margin:0}
.chart dd{margin:0;position:relative;height:2.1cqw;line-height:2.1cqw;font-weight:700;color:var(--ink)}
.chart svg{display:block;height:100%;width:100%;overflow:visible}
.chart rect{fill:var(--accent)}
.chart text{fill:currentColor;dominant-baseline:central}
.steps{list-style:none;margin:.4cqw 0 0;padding:0;display:grid;gap:.75cqw;font-size:1.95cqw;counter-reset:step}
.steps li{display:grid;grid-template-columns:2.6cqw 22cqw 1fr;align-items:center;gap:1cqw;background:var(--surface);border-left:.5cqw solid var(--accent);padding:.9cqw 1.4cqw;counter-increment:step}
.steps li::before{content:counter(step);font-weight:700;color:var(--accent)}
.steps strong:last-child{grid-column:2/-1}
.fit-1 :is(.points,table,.steps){zoom:.85}
.fit-2 :is(.points,table,.steps){zoom:.72}
.fit-3 :is(.points,table,.steps){zoom:.6}
@media print{body{display:block;background:white}main{width:100%}.slide,.slide[hidden]{display:grid!important;break-after:page;print-color-adjust:exact}}
"#;

const HTML_SCRIPT_HASH: &str = "3dIQj0HUyPs3wIlrIWp2TFFnbIxkNO1u+udqRJtarEw=";
const HTML_SCRIPT: &str = r#"const slides = Array.from(document.querySelectorAll('.slide'));
let index = 0;
function showSlide(next) {
  const bounded = Math.max(0, Math.min(slides.length - 1, next));
  if (bounded === index || !slides.length) return;
  slides[index].hidden = true;
  index = bounded;
  slides[index].hidden = false;
}
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    showSlide(index - 1);
  } else if (event.key === 'ArrowRight' || event.key === ' ') {
    event.preventDefault();
    showSlide(index + 1);
  }
});
"#;

pub(crate) fn render_slides_html(req: &PptExportRequest) -> String {
    let theme = match req.theme.as_str() {
        "dark" => "dark",
        "paper" => "paper",
        _ => "cobalt",
    };
    let mut html = String::from(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">"#,
    );
    let _ = write!(
        html,
        r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-{HTML_STYLE_HASH}'; script-src 'sha256-{HTML_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'"><title>"#,
    );
    push_escaped(&mut html, req.title.trim());
    let _ = write!(
        html,
        "</title><style>{HTML_STYLE}</style></head><body class=\"{theme}\"><main>"
    );
    for (index, slide) in req.slides.iter().enumerate() {
        let page = index + 1;
        let layout = slide.layout_name();
        let hidden = if index == 0 { "" } else { " hidden" };
        let _ = write!(
            html,
            r#"<section class="slide {layout}" aria-label="第 {page} 页"{hidden}><header class="slide-top"><span class="kicker">"#,
        );
        push_escaped(
            &mut html,
            if layout == "cover" {
                "技术支持平台"
            } else {
                req.title.trim()
            },
        );
        html.push_str("</span>");
        if req.is_demo {
            let _ = write!(html, r#"<strong class="demo">{PPT_DEMO}</strong>"#);
        }
        html.push_str(r#"</header><div class="slide-head"><h1 class="slide-title">"#);
        let title = if layout == "cover" && slide.title.trim().is_empty() {
            req.title.trim()
        } else {
            &slide.title
        };
        push_escaped(&mut html, title);
        html.push_str("</h1>");
        if !slide.subtitle.trim().is_empty() {
            html.push_str(r#"<p class="subtitle">"#);
            push_escaped(&mut html, &slide.subtitle);
            html.push_str("</p>");
        }
        let lines: Vec<_> = slide.bullets.iter().map(String::as_str).collect();
        let fit = match layout {
            "table" => usize::from(lines.len() > 9) + usize::from(lines.len() > 12),
            "steps" => usize::from(lines.len() > 5) + usize::from(lines.len() > 7),
            "compare" => compare_columns(&slide.bullets)
                .map(|column| {
                    let lines: Vec<_> = column.iter().map(String::as_str).collect();
                    fit_level(&lines, 356.0, 272.0, 19.0, 8.0)
                })
                .into_iter()
                .max()
                .unwrap_or(0),
            "bullets" => fit_level(&lines, 830.0, 300.0, 21.0, 8.0),
            _ => 0,
        };
        let _ = write!(html, r#"</div><div class="slide-body fit-{fit}">"#);
        if layout == "compare" && !slide.bullets.is_empty() {
            html.push_str(r#"<div class="comparison">"#);
            for column in compare_columns(&slide.bullets) {
                html.push_str("<div>");
                let (heading, lines) = column_heading(column);
                if let Some(heading) = heading {
                    html_element(&mut html, "h2", heading);
                }
                html_points(&mut html, lines);
                html.push_str("</div>");
            }
            html.push_str("</div>");
        } else {
            match layout {
                "metrics" => html_metrics(&mut html, &slide.bullets),
                "table" => html_table(&mut html, &slide.bullets),
                "chart" => html_chart(&mut html, &slide.bullets),
                "steps" => html_steps(&mut html, &slide.bullets),
                _ => html_points(&mut html, &slide.bullets),
            }
        }
        html.push_str(r#"</div><footer><span class="meta">"#);
        push_escaped(&mut html, &slide.meta);
        let _ = write!(
            html,
            r#"</span><span class="page-number">{page} / {}</span></footer></section>"#,
            req.slides.len(),
        );
    }
    let _ = write!(html, "</main><script>{HTML_SCRIPT}</script></body></html>");
    html
}

fn html_points(html: &mut String, items: &[String]) {
    if items.is_empty() {
        return;
    }
    html.push_str(r#"<ul class="points">"#);
    for item in items {
        html.push_str("<li>");
        push_escaped(html, item);
        html.push_str("</li>");
    }
    html.push_str("</ul>");
}

fn html_element(html: &mut String, tag: &str, text: &str) {
    let _ = write!(html, "<{tag}>");
    push_escaped(html, text);
    let _ = write!(html, "</{tag}>");
}

fn html_metrics(html: &mut String, items: &[String]) {
    html.push_str(r#"<ul class="points">"#);
    for item in items {
        html.push_str("<li>");
        let (label, value) = pair(item);
        if value.is_empty() {
            push_escaped(html, item);
        } else {
            html_element(html, "strong", value);
            html_element(html, "span", label);
        }
        html.push_str("</li>");
    }
    html.push_str("</ul>");
}

fn html_table(html: &mut String, lines: &[String]) {
    html.push_str("<table>");
    for (index, line) in lines.iter().enumerate() {
        html.push_str("<tr>");
        for cell in cells(line) {
            html_element(html, if index == 0 { "th" } else { "td" }, &cell);
        }
        html.push_str("</tr>");
    }
    html.push_str("</table>");
}

fn html_chart(html: &mut String, lines: &[String]) {
    let bars = chart_items(lines);
    let peak = bars.iter().map(|(_, value)| *value).fold(0.0, f32::max);
    html.push_str(r#"<dl class="chart">"#);
    for (label, value) in bars {
        html_element(html, "dt", label);
        // 内容安全策略不允许行内样式，条形长度用 SVG 属性表示。
        let width = if peak > 0.0 { 86.0 * value / peak } else { 0.0 }.max(0.3);
        let _ = write!(
            html,
            r#"<dd><svg><rect width="{width:.2}%" height="100%"/><text x="{:.2}%" y="50%">{value}</text></svg></dd>"#,
            width + 1.5,
        );
    }
    html.push_str("</dl>");
}

fn html_steps(html: &mut String, lines: &[String]) {
    html.push_str(r#"<ol class="steps">"#);
    for line in lines {
        html.push_str("<li>");
        let (name, detail) = pair(line);
        html_element(html, "strong", name);
        if !detail.is_empty() {
            html_element(html, "span", detail);
        }
        html.push_str("</li>");
    }
    html.push_str("</ol>");
}

#[cfg(test)]
mod ppt_tests {
    use super::*;
    use crate::support::commands::PptSlideDto;
    use std::collections::BTreeMap;

    fn deck() -> PptExportRequest {
        PptExportRequest {
            title: "现场 <演示> \" ' &".into(),
            theme: "dark".into(),
            is_demo: true,
            slides: vec![
                PptSlideDto {
                    layout: "cover".into(),
                    title: "现场 <演示>".into(),
                    subtitle: "保护 & 检测".into(),
                    meta: "引用 \" ' <出处>".into(),
                    bullets: vec!["第一行\n第二行\u{0000}".into()],
                },
                PptSlideDto {
                    layout: "compare".into(),
                    title: "</script><script>alert(1)</script>".into(),
                    bullets: vec!["左 <".into(), "右 >".into()],
                    ..Default::default()
                },
                PptSlideDto {
                    layout: "metrics".into(),
                    bullets: vec!["演示项".into()],
                    ..Default::default()
                },
                PptSlideDto {
                    layout: "invalid".into(),
                    ..Default::default()
                },
            ],
        }
    }

    fn stored_parts(mut data: &[u8]) -> BTreeMap<&str, &str> {
        let mut result = BTreeMap::new();
        let u16_at =
            |data: &[u8], offset| u16::from_le_bytes(data[offset..offset + 2].try_into().unwrap());
        let u32_at =
            |data: &[u8], offset| u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap());
        while data.starts_with(b"PK\x03\x04") {
            assert_eq!(u16_at(data, 8), 0);
            let name_end = 30 + usize::from(u16_at(data, 26));
            let start = name_end + usize::from(u16_at(data, 28));
            let end = start + u32_at(data, 18) as usize;
            let name = std::str::from_utf8(&data[30..name_end]).unwrap();
            let content = &data[start..end];
            assert_eq!(crc32(content), u32_at(data, 14));
            assert!(
                result
                    .insert(name, std::str::from_utf8(content).unwrap())
                    .is_none()
            );
            data = &data[end..];
        }
        assert!(data.starts_with(b"PK\x01\x02"));
        let eocd = &data[data.len() - 22..];
        assert_eq!(&eocd[..4], b"PK\x05\x06");
        assert_eq!(usize::from(u16_at(eocd, 10)), result.len());
        assert_eq!(u32_at(eocd, 12) as usize, data.len() - 22);
        result
    }

    #[test]
    fn pptx_has_wide_slides_with_escaped_text_and_complete_parts() {
        let pptx = build_slides_pptx(&deck());
        assert!(pptx.starts_with(b"PK\x03\x04"));
        let parts = stored_parts(&pptx);
        assert_eq!(parts.len(), 18);
        for name in [
            "[Content_Types].xml",
            "_rels/.rels",
            "ppt/presentation.xml",
            "ppt/_rels/presentation.xml.rels",
            "ppt/presProps.xml",
            "ppt/theme/theme1.xml",
            "ppt/slideLayouts/slideLayout1.xml",
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            "ppt/slideMasters/slideMaster1.xml",
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        ] {
            assert!(parts[name].starts_with(XML_DECL));
        }
        assert!(parts["ppt/presentation.xml"].contains(r#"<p:sldSz cx="12192000" cy="6858000"/>"#));
        for page in 1..=4 {
            let name = format!("ppt/slides/slide{page}.xml");
            let slide = parts[name.as_str()];
            assert!(slide.contains(&format!("{page} / 4")));
            assert!(slide.contains(PPT_DEMO));
            assert!(slide.contains("141C2C"));
            let rel = format!("ppt/slides/_rels/slide{page}.xml.rels");
            assert!(parts[rel.as_str()].contains(r#"Target="../slideLayouts/slideLayout1.xml""#));
            assert!(parts["[Content_Types].xml"].contains(&name));
            assert!(
                parts["ppt/_rels/presentation.xml.rels"]
                    .contains(&format!("slides/slide{page}.xml"))
            );
        }
        let cover = parts["ppt/slides/slide1.xml"];
        assert!(cover.contains("现场 &lt;演示&gt;"));
        assert!(cover.contains("保护 &amp; 检测"));
        assert!(cover.contains("引用 &quot; &apos; &lt;出处&gt;"));
        assert!(cover.contains("<a:br/>"));
        assert!(cover.contains("第二行\u{fffd}"));
        assert!(parts["ppt/slides/slide2.xml"].contains("&lt;/script&gt;"));
    }

    #[test]
    fn html_policy_matches_the_embedded_style_and_script() {
        use sha2::{Digest, Sha256};
        const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let encode = |text: &str| {
            let digest = Sha256::digest(text.as_bytes());
            let mut encoded = String::new();
            for part in digest.chunks(3) {
                let mut word = [0_u8; 4];
                word[1..=part.len()].copy_from_slice(part);
                let word = u32::from_be_bytes(word);
                for i in 0..4 {
                    encoded.push(if i > part.len() {
                        '='
                    } else {
                        CHARS[(word >> (18 - 6 * i)) as usize & 63] as char
                    });
                }
            }
            encoded
        };
        assert_eq!(encode(HTML_STYLE), HTML_STYLE_HASH);
        assert_eq!(encode(HTML_SCRIPT), HTML_SCRIPT_HASH);
    }

    #[test]
    fn rich_layouts_become_native_tables_bars_and_steps() {
        let page = |layout: &str, bullets: &[&str]| PptSlideDto {
            layout: layout.into(),
            title: layout.into(),
            bullets: bullets.iter().map(|line| line.to_string()).collect(),
            ..Default::default()
        };
        let deck = PptExportRequest {
            title: "演示".into(),
            theme: "cobalt".into(),
            is_demo: false,
            slides: vec![
                page("table", &["代码 | 次数", "OC1 <高> ｜ 4", "OV2"]),
                page("chart", &["OC1 | 4", "OV2 | 2", "说明 | 无数值"]),
                page("steps", &["断电 | 等待放电", "紧固端子"]),
                page("metrics", &["排查记录 | 12"]),
                page(
                    "compare",
                    &["# 处理前", "报警", "---", "# 处理后", "正常", "稳定"],
                ),
                page("section", &[]),
            ],
        };
        let pptx = build_slides_pptx(&deck);
        let parts = stored_parts(&pptx);
        let table = parts["ppt/slides/slide1.xml"];
        assert!(table.contains("<a:tbl>") && table.contains("OC1 &lt;高&gt;"));
        assert_eq!(table.matches("<a:tr ").count(), 3);
        assert_eq!(table.matches("<a:tc>").count(), 6);
        let width = |label: &str, slide: &str| {
            let rest = slide.split_once(label).unwrap().1;
            let rest = rest.split_once("cx=\"").unwrap().1;
            rest.split_once('"').unwrap().0.parse::<usize>().unwrap()
        };
        let chart = parts["ppt/slides/slide2.xml"];
        assert_eq!(width(">OC1<", chart), 2 * width(">OV2<", chart));
        assert!(!chart.contains("无数值"));
        assert!(parts["ppt/slides/slide3.xml"].contains("等待放电"));
        assert!(parts["ppt/slides/slide4.xml"].contains(r#"sz="3600""#));
        let html = render_slides_html(&deck);
        assert_eq!(html.matches("<tr>").count(), 3);
        assert_eq!(html.matches("<rect width=").count(), 2);
        assert!(html.contains("<h2>处理前</h2>") && !html.contains("<li>---"));
        assert!(!html.contains("style=\""));
    }

    #[test]
    fn html_is_self_contained_and_escapes_each_slide_field() {
        let html = render_slides_html(&deck());
        assert!(html.contains("default-src 'none'; style-src 'sha256-"));
        assert!(html.contains("script-src 'sha256-"));
        assert!(!html.contains("unsafe-inline"));
        assert!(html.contains("aspect-ratio:16/9"));
        assert!(
            html.contains("ArrowLeft")
                && html.contains("ArrowRight")
                && html.contains("event.key === ' '")
        );
        assert_eq!(html.matches("<script>").count(), 1);
        assert_eq!(html.matches("<link ").count(), 0);
        assert_eq!(html.matches("src=").count(), 0);
        assert!(html.contains("<title>现场 &lt;演示&gt; &quot; &apos; &amp;</title>"));
        assert!(html.contains("保护 &amp; 检测"));
        assert!(html.contains("引用 &quot; &apos; &lt;出处&gt;"));
        assert!(html.contains("&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("左 &lt;") && html.contains("右 &gt;"));
        assert!(html.contains(r#"class="slide bullets" aria-label="第 4 页" hidden"#));
        assert_eq!(html.matches(PPT_DEMO).count(), 4);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> ServiceReportExport {
        let mut report: ServiceReportExport = serde_json::from_value(serde_json::json!({
            "title": "现场报告 < > & \" '",
            "template": "troubleshoot",
            "info": [["客户 / 现场", "测试现场"], ["设备型号", "演示设备"], ["故障代码", ""]],
            "sections": [
                {"title": "故障现象", "body": "第一行\r\n第二行\t实测\u{0000}"},
                {"title": "现场实测", "table": {"columns": ["步骤", "结果", "说明"], "rows": [["检查记录", "异常", "读数 > 0"]]}}
            ],
            "basis_lines": ["演示依据 < &"],
            "signers": ["服务工程师", "客户代表"],
            "pack_line": "资源包来源：演示",
            "is_demo": true
        }))
        .unwrap();
        report.report_date = "2026-11-28".to_owned();
        report
    }

    fn u16_at(bytes: &[u8], offset: usize) -> u16 {
        u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
    }

    fn u32_at(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
    }

    #[test]
    fn report_zip_contains_required_openxml_parts_and_escaped_content() {
        let bytes = build_report_docx(&report());
        let expected_names = [
            "[Content_Types].xml",
            "_rels/.rels",
            "word/_rels/document.xml.rels",
            "word/document.xml",
            "word/footer1.xml",
            "word/styles.xml",
        ];
        let eocd = bytes.len() - 22;
        assert_eq!(&bytes[..4], b"PK\x03\x04");
        assert_eq!(&bytes[eocd..eocd + 4], b"PK\x05\x06");
        assert_eq!(usize::from(u16_at(&bytes, eocd + 10)), expected_names.len());
        let directory_offset = u32_at(&bytes, eocd + 16) as usize;
        assert_eq!(directory_offset + u32_at(&bytes, eocd + 12) as usize, eocd);

        let mut central = directory_offset;
        for name in expected_names {
            assert_eq!(&bytes[central..central + 4], b"PK\x01\x02");
            let name_len = usize::from(u16_at(&bytes, central + 28));
            assert_eq!(
                &bytes[central + 46..central + 46 + name_len],
                name.as_bytes()
            );
            let local = u32_at(&bytes, central + 42) as usize;
            assert_eq!(&bytes[local..local + 4], b"PK\x03\x04");
            assert_eq!(u16_at(&bytes, local + 8), 0);
            assert_eq!(&bytes[local + 30..local + 30 + name_len], name.as_bytes());
            let start = local + 30 + name_len;
            let end = start + u32_at(&bytes, local + 18) as usize;
            let part = &bytes[start..end];
            assert_eq!(crc32(part), u32_at(&bytes, central + 16));
            let xml = std::str::from_utf8(part).unwrap();
            assert!(xml.starts_with("<?xml"));
            if name == "word/document.xml" {
                assert!(xml.contains("现场报告 &lt; &gt; &amp; &quot; &apos;"));
                assert!(xml.contains("第一行</w:t><w:br/>"));
                assert!(xml.contains("第二行</w:t><w:tab/>"));
                assert!(xml.contains("实测\u{fffd}"));
                assert!(xml.contains("故障排查报告 · 2026-11-28"));
                assert!(xml.contains("测试现场"));
                assert!(xml.contains("读数 &gt; 0"));
                assert!(xml.contains("服务工程师："));
                assert!(xml.contains("客户代表："));
                assert!(xml.contains("资源包来源：演示"));
                assert!(xml.contains(REPORT_DEMO));
                assert!(xml.contains(r#"<w:pStyle w:val="ReportNotice"/>"#));
            }
            central += 46 + name_len;
        }
        assert_eq!(central, eocd);
    }

    #[test]
    fn optional_sections_are_omitted_when_disabled() {
        let mut report = report();
        report.sections.truncate(1);
        report.signers.clear();
        report.is_demo = false;
        let xml = render_document(&report);
        assert!(!xml.contains("现场实测"));
        assert!(!xml.contains("签字确认"));
        assert!(!xml.contains(REPORT_DEMO));
        assert!(xml.contains(REPORT_SAFETY));
    }

    #[test]
    fn zip_uses_standard_crc_and_utf8_filenames() {
        let name = "报告/附件.txt";
        let data = b"123456789";
        let zip = store_zip(&[(name, data)]).unwrap();
        assert_eq!(u16_at(&zip, 6), 1 << 11);
        assert_eq!(u32_at(&zip, 14), 0xcbf4_3926);
        assert_eq!(usize::from(u16_at(&zip, 26)), name.len());
        assert_eq!(&zip[30..30 + name.len()], name.as_bytes());
        let central = 30 + name.len() + data.len();
        assert_eq!(u16_at(&zip, central + 8), 1 << 11);
        assert_eq!(
            &zip[central + 46..central + 46 + name.len()],
            name.as_bytes()
        );
    }
}
