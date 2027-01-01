# -*- coding: utf-8 -*-
"""生成验证用测试 deck：覆盖常见版式（16:9 / 4:3 / 边界 case），查放映渲染异常。
只产 zip+xml，不依赖任何库。输出到 web/tests/fixtures/。"""
import zipfile, zlib, struct, os

OUT = os.path.join(os.path.dirname(__file__), "..", "web", "tests", "fixtures")
OUT = os.path.abspath(OUT)

EMU = 914400

def png(w, h, fn):
    def chunk(t, d):
        c = t + d
        return struct.pack(">I", len(d)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)
    rows = b""
    for y in range(h):
        row = b"\x00"
        for x in range(w):
            row += bytes((x * 255 // w, y * 255 // h, 128))
        rows += row
    data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))
    with open(fn, "wb") as f:
        f.write(data)

THEME = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">
<a:themeElements>
<a:clrScheme name="T"><a:dk1><a:srgbClr val="1F2937"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="0F172A"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
<a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="7C3AED"/></a:accent2>
<a:accent3><a:srgbClr val="059669"/></a:accent3><a:accent4><a:srgbClr val="D97706"/></a:accent4>
<a:accent5><a:srgbClr val="DC2626"/></a:accent5><a:accent6><a:srgbClr val="0891B2"/></a:accent6>
<a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme>
<a:fontScheme name="T"><a:majorFont><a:latin typeface="Segoe UI Semibold"/><a:ea typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Segoe UI"/><a:ea typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="T"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
</a:fmtScheme></a:themeElements></a:theme>"""

def sp(sid, name, x, y, w, h, body, fill=None, ln=None, geom='<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'):
    f = fill or '<a:noFill/>'
    l = ln or '<a:ln><a:noFill/></a:ln>'
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
            f'<p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>{geom}{f}{l}</p:spPr>'
            f'<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>{body}</p:txBody></p:sp>')

def para(text, sz=1800, b=0, color=None, algn=None, lvl=0, lnspc=None, italic=0):
    # f-string 表达式里不能有反斜杠（py<3.12 语法错误）：属性串先拼好再插值
    attrs = ""
    if algn:
        attrs += ' algn="' + algn + '"'
    if lvl:
        attrs += ' lvl="' + str(lvl) + '"'
    ppr = f'<a:pPr{attrs}>'
    if lnspc:
        ppr += f'<a:lnSpc><a:spcPts val="{lnspc}"/></a:lnSpc>'
    ppr += '<a:buChar char="•"/></a:pPr>' if lvl else '<a:buNone/></a:pPr>'
    rpr = f'<a:rPr lang="zh-CN" sz="{sz}" b="{b}" i="{italic}" dirty="0">'
    if color:
        rpr += f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
    rpr += '</a:rPr>'
    return f'<a:p>{ppr}<a:r>{rpr}<a:t>{text}</a:t></a:r></a:p>'

def scheme_para(text, sz, scheme, b=0):
    return (f'<a:p><a:pPr><a:buNone/></a:pPr><a:r><a:rPr lang="zh-CN" sz="{sz}" b="{b}" dirty="0">'
            f'<a:solidFill><a:schemeClr val="{scheme}"/></a:solidFill></a:rPr><a:t>{text}</a:t></a:r></a:p>')

def slide(shapes, bg=None):
    b = f'<p:bg><p:bgPr>{bg}</p:bgPr></p:bg>' if bg else ''
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<p:cSld>{b}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
            + ''.join(shapes) + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>')

def tbl_shape(sid, x, y, colws, rows):
    grid = ''.join(f'<a:gridCol w="{c}"/>' for c in colws)
    trs = ''
    for h, cells in rows:
        tcs = ''
        for (cw_span, fill, paras) in cells:
            tcs += (f'<a:tc gridSpan="{cw_span}"><a:txBody><a:bodyPr/><a:lstStyle/>{paras}</a:txBody>'
                    f'<a:tcPr>{fill}</a:tcPr></a:tc>')
            if cw_span > 1:
                # OOXML：gridSpan 格后必须跟 hMerge 占位格，否则列数与 tblGrid 不符
                tcs += '<a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/></a:txBody><a:tcPr/></a:tc>'
        trs += f'<a:tr h="{h}">{tcs}</a:tr>'
    return (f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{sid}" name="tbl{sid}"/>'
            '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
            f'<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{sum(colws)}" cy="{sum(r[0] for r in rows)}"/></p:xfrm>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
            f'<a:tbl><a:tblPr/><a:tblGrid>{grid}</a:tblGrid>{trs}</a:tbl>'
            '</a:graphicData></a:graphic></p:graphicFrame>')

def deck(path, cx, cy, slides, image=None):
    n = len(slides)
    ct = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
          '<Default Extension="xml" ContentType="application/xml"/>']
    if image:
        ct.append('<Default Extension="png" ContentType="image/png"/>')
    ct.append('<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>')
    ct.append('<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>')
    for i in range(1, n + 1):
        ct.append(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
    ct.append('</Types>')
    pres = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<p:sldSz cx="{cx}" cy="{cy}"/><p:sldIdLst>'
            + ''.join(f'<p:sldId id="{256+i}" r:id="rId{i+2}"/>' for i in range(n))
            + '</p:sldIdLst></p:presentation>')
    pres_rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                 '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">']
    for i in range(n):
        pres_rels.append(f'<Relationship Id="rId{i+2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i+1}.xml"/>')
    pres_rels.append(f'<Relationship Id="rId{n+2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>')
    pres_rels.append('</Relationships>')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', ''.join(ct))
        z.writestr('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
        z.writestr('ppt/presentation.xml', pres)
        z.writestr('ppt/_rels/presentation.xml.rels', ''.join(pres_rels))
        z.writestr('ppt/theme/theme1.xml', THEME)
        for i, s in enumerate(slides):
            z.writestr(f'ppt/slides/slide{i+1}.xml', s)
            if image and i == image[0]:
                z.writestr(f'ppt/slides/_rels/slide{i+1}.xml.rels',
                           '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>')
                z.writestr('ppt/media/image1.png', open(image[1], 'rb').read())
    print('wrote', path)

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    img = os.path.join(OUT, '_tmp_img.png')
    png(96, 64, img)
    I = int(EMU)
    # ---- 16:9 常见版式 ----
    s1 = slide([
        sp(2, 't', I, I, 10*I, int(1.6*I), para('16:9 常见版式', 4000, 1, '1F2937', algn='ctr'), geom='<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'),
        sp(3, 's', I, int(2.8*I), 10*I, int(0.8*I), scheme_para('主题色 schemeClr 副标题', 2000, 'accent1')),
    ])
    s2 = slide([
        sp(2, 'b', I, int(0.6*I), 11*I, int(5*I),
           para('一级要点加粗', 2400, 1) + para('二级要点', 2000, 0, lvl=1) + para('二级要点二', 2000, 0, lvl=1, lnspc=3000) + para('两端对齐长段落测试换行行为与行距 spcPts 的叠加效果是否稳定', 1800, 0, algn='just', lnspc=2600) + para('斜体与颜色', 1800, 0, color='DC2626', italic=1)),
    ])
    s3 = slide([
        tbl_shape(2, I, I, [int(3*I), int(3*I), int(3*I)], [
            (int(0.6*I), [(1, '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>', scheme_para('表头一', 1600, 'lt1', 1)), (1, '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>', scheme_para('表头二', 1600, 'lt1', 1)), (1, '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>', scheme_para('表头三', 1600, 'lt1', 1))]),
            (int(0.6*I), [(2, '<a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill>', para('跨两列单元格', 1600)), (1, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', para('单列', 1600))]),
            (int(0.6*I), [(1, '<a:noFill/>', para('无填充格', 1600)), (1, '<a:solidFill><a:schemeClr val="accent3"><a:alpha val="30000"/></a:schemeClr></a:solidFill>', para('半透明填充', 1600)), (1, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', para('白底', 1600))]),
        ]),
    ])
    s4 = slide([
        '<p:pic><p:nvPicPr><p:cNvPr id="2" name="pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm rot="10800000"><a:off x="' + str(I) + '" y="' + str(I) + '"/><a:ext cx="' + str(int(3*I)) + '" cy="' + str(int(2*I)) + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>',
        sp(3, 'cap', int(4.5*I), int(2*I), int(4*I), int(1.2*I), para('图片旋转 180°+ 标题；此框 anchor 默认顶', 1600)),
    ])
    s5 = slide([
        '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="grp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="' + str(int(2*I)) + '" y="' + str(int(2*I)) + '"/><a:ext cx="' + str(int(4*I)) + '" cy="' + str(int(2*I)) + '"/><a:chOff x="0" y="0"/><a:chExt cx="' + str(int(2*I)) + '" cy="' + str(int(1*I)) + '"/></a:xfrm></p:grpSpPr>'
        + sp(3, 'e1', 0, 0, int(1*I), int(1*I), '', fill='<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>', geom='<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>')
        + sp(4, 'e2', int(1*I), 0, int(1*I), int(1*I), '', fill='<a:solidFill><a:schemeClr val="accent6"/></a:solidFill>', geom='<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>')
        + '</p:grpSp>',
        sp(5, 'g', I, int(5*I), 10*I, int(1.2*I), para('组内两椭圆按 chOff/chExt 放大 2 倍应等比', 1600, algn='ctr'), fill='<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="2563EB"/></a:gs><a:gs pos="100000"><a:srgbClr val="7C3AED"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>'),
    ], bg='<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0F172A"/></a:gs><a:gs pos="100000"><a:srgbClr val="1E293B"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>')
    deck(os.path.join(OUT, 'wps-t169.pptx'), 12192000, 6858000, [s1, s2, s3, s4, s5], image=(3, img))
    # ---- 4:3 ----
    t1 = slide([sp(2, 't', I, I, 8*I, int(1.4*I), para('4:3 稿面', 3600, 1, '1F2937', algn='ctr'))])
    t2 = slide([
        sp(2, 'b', I, int(0.5*I), 8*I, int(3*I), para('要点一', 2200, 1) + para('要点二', 2200, 1)),
        tbl_shape(3, I, int(3.8*I), [int(2*I), int(2*I), int(2*I)], [
            (int(0.5*I), [(1, '<a:solidFill><a:schemeClr val="accent4"/></a:solidFill>', para('A', 1400, 1, 'FFFFFF')), (1, '<a:solidFill><a:schemeClr val="accent4"/></a:solidFill>', para('B', 1400, 1, 'FFFFFF')), (1, '<a:solidFill><a:schemeClr val="accent4"/></a:solidFill>', para('C', 1400, 1, 'FFFFFF'))]),
            (int(0.5*I), [(1, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', para('1', 1400)), (1, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', para('2', 1400)), (1, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', para('3', 1400))]),
        ]),
    ])
    t3 = slide([
        sp(2, 'r', I, I, int(2*I), int(1.2*I), '', fill='<a:solidFill><a:schemeClr val="accent5"/></a:solidFill>', geom='<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 20000"/></a:avLst></a:prstGeom>'),
        sp(3, 'a', int(3.5*I), I, int(2*I), int(1.2*I), '', fill='<a:solidFill><a:schemeClr val="accent3"/></a:solidFill>', geom='<a:prstGeom prst="rightArrow"><a:avLst/></a:prstGeom>'),
        sp(4, 't', int(6*I), I, int(2.5*I), int(1.2*I), para('形状与 4:3 边距', 1600, algn='ctr')),
    ])
    deck(os.path.join(OUT, 'wps-t43.pptx'), 9144000, 6858000, [t1, t2, t3])
    # ---- 边界 case ----
    e1 = slide([], bg='<a:solidFill><a:srgbClr val="0F172A"/></a:solidFill>')
    e2 = slide([sp(2, 'w', int(5*I), int(3*I), int(2*I), int(1*I), para('OK', 4400, 1, '1F2937', algn='ctr'))])
    long_txt = '很长的段落需要逐字换行' * 6
    e3 = slide([sp(2, 'p', I, I, int(6*I), int(5*I), para(long_txt, 1800))])
    e4 = slide([
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="ctr"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="' + str(I) + '" y="' + str(I) + '"/><a:ext cx="' + str(int(4*I)) + '" cy="' + str(int(1.5*I)) + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/>' + para('垂直居中 anchor=ctr', 2000, 1) + '</p:txBody></p:sp>',
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="nowrap"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="' + str(I) + '" y="' + str(int(3*I)) + '"/><a:ext cx="' + str(int(2*I)) + '" cy="' + str(int(0.8*I)) + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="none"/><a:lstStyle/>' + para('wrap=none 不许换行溢出去', 1800) + '</p:txBody></p:sp>',
    ])
    e5 = slide([
        sp(2, 'ell', int(2*I), int(2*I), int(4*I), int(3*I), '', fill='<a:solidFill><a:schemeClr val="accent6"/></a:solidFill>', geom='<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'),
        sp(3, 'rect', int(3*I), int(3*I), int(4*I), int(2*I), '', fill='<a:solidFill><a:srgbClr val="DC2626"><a:alpha val="60000"/></a:srgbClr></a:solidFill>'),
    ])
    e6 = slide([
        sp(2, 'z', I, I, int(5*I), int(1*I), scheme_para('主题字体 major + schemeClr', 2000, 'accent2', 1)),
        sp(3, 'y', I, int(2.2*I), int(5*I), int(1*I), para('正文 minor 字体', 1600)),
    ])
    deck(os.path.join(OUT, 'wps-tdge.pptx'), 12192000, 6858000, [e1, e2, e3, e4, e5, e6])
    os.remove(img)