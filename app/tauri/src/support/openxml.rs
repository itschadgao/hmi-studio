//! 离线生成服务报告、演示文稿及其 OpenXML / STORE ZIP 部件。

use std::fmt::Write;

use crate::support::commands::{
    PptExportRequest, REPORT_DEMO, REPORT_SAFETY, REPORT_SIGNATURES, ServiceReportExport,
};

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

const DOCUMENT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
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
</w:styles>"#;

/// ZIP32 超出容量时返回空字节串，由导出命令报告错误。
pub(crate) fn build_report_docx(report: &ServiceReportExport) -> Vec<u8> {
    let document = render_document(report);
    store_zip(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("word/_rels/document.xml.rels", DOCUMENT_RELS.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/styles.xml", STYLES.as_bytes()),
    ])
    .unwrap_or_default()
}

fn render_document(report: &ServiceReportExport) -> String {
    let mut xml = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    paragraph(&mut xml, report.title.trim(), Some("ReportTitle"));
    paragraph(
        &mut xml,
        &format!(
            "技术支持平台 · {} · {}",
            report.template_name(),
            report.report_date
        ),
        None,
    );
    if report.is_demo {
        paragraph(&mut xml, REPORT_DEMO, Some("ReportNotice"));
    }

    heading(&mut xml, "设备铭牌");
    let equipment = report
        .equipment()
        .map(|(label, value)| format!("{label}：{value}"));
    start_table(&mut xml, &[4920, 4920]);
    table_row(&mut xml, &[&equipment[0], &equipment[1]], false);
    table_row(&mut xml, &[&equipment[2], &equipment[3]], false);
    xml.push_str("</w:tbl>");

    heading(&mut xml, "故障现象");
    paragraph(&mut xml, &report.symptom, None);
    heading(&mut xml, "诊断结论");
    paragraph(&mut xml, &report.root_cause, None);

    if !report.checklist.is_empty() {
        heading(&mut xml, "现场排查实测");
        start_table(&mut xml, &[3600, 1320, 4920]);
        table_row(&mut xml, &["步骤", "结果", "实测简注"], true);
        for item in &report.checklist {
            table_row(
                &mut xml,
                &[&item.text, item.status_label(), &item.note],
                false,
            );
        }
        xml.push_str("</w:tbl>");
    }

    heading(&mut xml, "排查依据索引");
    if report.basis_lines.is_empty() {
        paragraph(&mut xml, "无可列出的排查依据。", None);
    }
    for (index, basis) in report.basis_lines.iter().enumerate() {
        paragraph(&mut xml, &format!("{}. {basis}", index + 1), None);
    }

    heading(&mut xml, "处理措施");
    paragraph(&mut xml, &report.resolution, None);
    heading(&mut xml, "备注");
    paragraph(&mut xml, &report.note, None);
    heading(&mut xml, "安全提示与核对");
    paragraph(&mut xml, REPORT_SAFETY, Some("ReportNotice"));

    if report.include_sign {
        heading(&mut xml, "双方签字确认");
        start_table(&mut xml, &[4920, 4920]);
        table_row(&mut xml, &REPORT_SIGNATURES, false);
        xml.push_str("</w:tbl>");
    }
    paragraph(&mut xml, &report.pack_line, None);
    xml.push_str(
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>
<w:pgMar w:top="1020" w:right="1020" w:bottom="1020" w:left="1020" w:header="720" w:footer="720" w:gutter="0"/>
</w:sectPr></w:body></w:document>"#,
    );
    xml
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

fn start_table(xml: &mut String, widths: &[u32]) {
    let width: u32 = widths.iter().sum();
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
    xml.push_str(r#"</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>"#);
    for width in widths {
        let _ = write!(xml, r#"<w:gridCol w:w="{width}"/>"#);
    }
    xml.push_str("</w:tblGrid>");
}

fn table_row(xml: &mut String, cells: &[&str], header: bool) {
    xml.push_str("<w:tr>");
    if header {
        xml.push_str("<w:trPr><w:tblHeader/></w:trPr>");
    }
    for cell in cells {
        xml.push_str("<w:tc>");
        paragraph(xml, cell, None);
        xml.push_str("</w:tc>");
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
}

impl SlideShapes {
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
        let [x, y, w, h] = bounds.map(|unit| unit * 12_700);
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
}

fn render_ppt_slide(
    req: &PptExportRequest,
    slide: &crate::support::commands::PptSlideDto,
    page: usize,
    palette: &Palette,
) -> String {
    let layout = slide.layout_name();
    let cover = layout == "cover";
    let mut shapes = SlideShapes {
        xml: format!(
            r#"{XML_DECL}<p:sld {PRESENTATION_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>{GROUP_SHAPE}"#,
            palette.background,
        ),
        next_id: 2,
    };
    let title = if cover && slide.title.trim().is_empty() {
        req.title.trim()
    } else {
        &slide.title
    };
    let (heading_y, title_height, title_pt) = if cover { (105, 110, 46) } else { (54, 78, 33) };
    let kicker = if cover {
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
    shapes.text(
        [52, heading_y + title_height, 856, 53],
        &[&slide.subtitle],
        20,
        palette.muted,
        false,
        None,
        false,
    );

    let items: Vec<_> = slide.bullets.iter().map(String::as_str).collect();
    match layout {
        "metrics" => {
            let columns = items.len().clamp(1, 3);
            let rows = items.len().div_ceil(columns).max(1);
            let row_height = (307 / rows).max(1);
            let column_width = 858 / columns;
            for (i, item) in items.iter().enumerate() {
                shapes.text(
                    [
                        52 + (i % columns) * column_width,
                        187 + (i / columns) * row_height,
                        column_width - 12,
                        row_height.saturating_sub(10).max(1),
                    ],
                    &[item],
                    23,
                    palette.ink,
                    true,
                    Some(palette.surface),
                    false,
                );
            }
        }
        "compare" => {
            let (left, right) = items.split_at(items.len().div_ceil(2));
            for (x, column) in [(52, left), (490, right)] {
                shapes.text(
                    [x, 187, 418, 300],
                    column,
                    21,
                    palette.ink,
                    false,
                    Some(palette.surface),
                    true,
                );
            }
        }
        _ => {
            let y = if cover { 288 } else { 186 };
            shapes.text(
                [52, y, 856, 486 - y],
                &items,
                21,
                palette.ink,
                false,
                None,
                true,
            );
        }
    }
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
const HTML_STYLE_HASH: &str = "DPfaHHMRCdLS1dQz4P8kSB/cXMQJVS9BFrwsoxHWR7E=";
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
.comparison .points{background:var(--surface);min-width:0;padding:1.4cqw 1.4cqw 1.4cqw 3.8cqw}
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
        html.push_str(r#"</div><div class="slide-body">"#);
        if layout == "compare" && !slide.bullets.is_empty() {
            html.push_str(r#"<div class="comparison">"#);
            let (left, right) = slide.bullets.split_at(slide.bullets.len().div_ceil(2));
            html_points(&mut html, left);
            html_points(&mut html, right);
            html.push_str("</div>");
        } else {
            html_points(&mut html, &slide.bullets);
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
            "customer": "测试现场",
            "model": "演示设备",
            "fault_code": "",
            "load_type": "",
            "symptom": "第一行\r\n第二行\t实测\u{0000}",
            "basis_lines": ["演示依据 < &"],
            "root_cause": "演示诊断",
            "resolution": "演示处理",
            "note": "",
            "pack_line": "资源包来源：演示",
            "is_demo": true,
            "checklist": [{"text": "检查记录", "status": "abnormal", "note": "读数 > 0"}]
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
                assert!(xml.contains("工程师签名"));
                assert!(xml.contains("客户签名"));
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
        report.checklist.clear();
        report.include_sign = false;
        report.is_demo = false;
        let xml = render_document(&report);
        assert!(!xml.contains("现场排查实测"));
        assert!(!xml.contains("双方签字确认"));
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
