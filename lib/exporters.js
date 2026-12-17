/*
 * 导出模块：CSV / Excel(.xlsx) / 统计汇总表
 * - CSV 带 UTF-8 BOM + CRLF，Excel 直接打开中文不乱码
 * - XLSX 零依赖手写（标准 OOXML + ZIP），支持多工作表、表头加粗、冻结首行、列宽
 */
'use strict';
const zlib = require('zlib');
const SCHEMA = require('./schema.js');
const LOGIC = require('./logic.js');
const FMT = require('./format.js');

// 题号一律由当前 v1.1 题库推导，禁止手写“第N题”
const qno = (qid) => SCHEMA.noOf(qid);

/* ================= CSV ================= */
function csvCell(v) {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** @param {Array<Array>} rows 二维数组 */
function toCSV(rows) {
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function recordsToRows(records) {
  const cols = FMT.columnDefs();
  const header = cols.map(c => c.header);
  const rows = records.map(rec => {
    const ex = FMT.exportRow(rec);
    return cols.map(c => ex[c.key] === undefined ? '' : ex[c.key]);
  });
  return [header].concat(rows);
}

/* ================= XLSX ================= */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** 极简 ZIP（deflate），足够生成 xlsx */
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(8, 8);      // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);  // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), centralBuf, end]);
}

function xmlEsc(s) {
  return String(s === undefined || s === null ? '' : s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function colName(i) {
  let s = '';
  i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

function sheetXml(rows, opts) {
  opts = opts || {};
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
  const cols = opts.colWidths || [];
  let colsXml = '';
  if (cols.length) {
    colsXml = '<cols>' + cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
  }
  const sheetViews = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
  const rowXml = rows.map((row, ri) => {
    const cells = row.map((v, ci) => {
      const ref = colName(ci) + (ri + 1);
      if (v === null || v === undefined || v === '') return '';
      const style = ri === 0 ? ' s="1"' : '';
      if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    sheetViews + colsXml + `<sheetData>${rowXml}</sheetData></worksheet>`;
}

function safeSheetName(name, used) {
  let n = String(name).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31) || 'Sheet';
  let base = n, i = 2;
  while (used.has(n)) { n = (base.slice(0, 28) + '_' + i++).slice(0, 31); }
  used.add(n);
  return n;
}

/** sheets: [{ name, rows:[...], colWidths?:[] }] → xlsx Buffer */
function buildXlsx(sheets) {
  const used = new Set();
  const sheetMeta = sheets.map(s => ({ name: safeSheetName(s.name, used), rows: s.rows, colWidths: s.colWidths || [] }));
  const sheetFiles = sheetMeta.map((s, i) => ({
    name: `xl/worksheets/sheet${i + 1}.xml`,
    data: sheetXml(s.rows, { colWidths: s.colWidths })
  }));
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheetMeta.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '</Types>';
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';
  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    sheetMeta.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets></workbook>';
  const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheetMeta.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${sheetMeta.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>';
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="微软雅黑"/></font><font><b/><sz val="11"/><name val="微软雅黑"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';
  return zip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: styles }
  ].concat(sheetFiles));
}

/** 原始答卷导出为 xlsx（单表） */
function recordsToXlsx(records) {
  const rows = recordsToRows(records);
  const widths = rows[0].map((h, i) => i < 8 ? 18 : 24);
  return buildXlsx([{ name: '原始答卷', rows, colWidths: widths }]);
}

/* ================= 统计汇总表 ================= */
function summaryRows(stats) {
  const rows = [];
  rows.push(['AI使用与实际需求调查平台 - 统计汇总']);
  rows.push(['生成时间', stats.generatedAt]);
  rows.push(['问卷版本', stats.meta.versions.join(', ') || '-']);
  rows.push([]);
  rows.push(['一、样本概览']);
  rows.push(['指标', '数值']);
  rows.push(['总提交量（数据库全部，含正式/测试/无效）', stats.meta.allSubmissions]);
  rows.push(['正式有效答卷总数（排除测试/无效数据）', stats.meta.validAll]);
  rows.push(['测试数据总数（不纳入正式统计）', stats.meta.testAll]);
  rows.push(['无效数据总数（不纳入正式统计）', stats.meta.invalidAll]);
  rows.push(['当前筛选记录数', stats.meta.filteredAll]);
  rows.push(['当前筛选正式有效答卷', stats.meta.valid]);
  rows.push(['当前筛选测试数据', stats.meta.filteredTest]);
  rows.push(['当前筛选无效数据', stats.meta.invalid]);
  rows.push(['今日新增（正式数据）', stats.meta.today]);
  rows.push(['近7天新增（正式数据）', stats.meta.last7Days]);
  rows.push(['统计口径', '以下各题分布、交叉分析与样本基数均已排除测试数据与无效数据']);
  rows.push(['样本量提示阈值', `低于${stats.threshold}份的群体请谨慎解读`]);
  rows.push([]);

  const dist = (title, d) => {
    if (!d) return; // text 等无分布类型的题目（如 v1.2 q34 开放反馈）
    rows.push([title]);
    rows.push(['选项', '人数', '占比(%)', '样本基数', '不适用', '未填写']);
    if (d.type === 'matrix') {
      const head = ['项目'];
      d.cols.forEach(c => head.push(c.label + '(人数)'));
      head.push('均值(1-4)');
      rows.push(head);
      d.rows.forEach(r => {
        const line = [r.label];
        r.cols.forEach(c => line.push(c.n));
        line.push(r.mean);
        rows.push(line);
      });
      rows.push(['样本基数', d.base]);
    } else {
      d.options.forEach(o => rows.push([o.label, o.n, o.pct, d.base, d.na, d.missing]));
    }
    rows.push([]);
  };

  rows.push(['二、各题分布（仅统计正式有效答卷，已排除测试/无效数据）']);
  rows.push([]);
  SCHEMA.questions.forEach(q => {
    const d = stats.dists[q.id];
    dist(`第${q.no}题 ${q.text}`, d);
  });

  rows.push(['三、免费与付费方式分布']);
  rows.push(['类别', '人数', '占比(%)', '样本基数']);
  stats.freePaid.parts.forEach(p => rows.push([p.label, p.n, p.pct, stats.freePaid.base]));
  rows.push([]);

  rows.push(['四、不同年龄群体 AI 使用情况']);
  rows.push(['年龄群体', '样本量', '使用过AI人数', '使用率(%)', '从未使用人数', '付费人数', '付费率(%)', 'AI认知均值(1-5)']);
  stats.cross.ageUsage.forEach(g => rows.push([g.label, g.n, g.used, g.usedPct, g.never, g.paid, g.paidPct, g.knowAvg]));
  rows.push([]);

  rows.push(['五、不同身份群体 AI 使用情况']);
  rows.push(['身份群体', '样本量', '使用过AI人数', '使用率(%)', '从未使用人数', '付费人数', '付费率(%)', 'AI认知均值(1-5)']);
  stats.cross.identityUsage.forEach(g => rows.push([g.label, g.n, g.used, g.usedPct, g.never, g.paid, g.paidPct, g.knowAvg]));
  rows.push([]);

  const needsTable = (title, tbl) => {
    rows.push([title]);
    const head = [tbl.groupLabel, '样本量'].concat(tbl.needOptions.map(o => o.label + '(人数)'));
    rows.push(head);
    tbl.groups.forEach(g => rows.push([g.label, g.n].concat(g.counts)));
    rows.push([]);
  };
  rows.push(['六、不同群体需求分布（第' + qno('q19') + '题，多选计数）']);
  rows.push([]);
  needsTable('按年龄群体', stats.cross.ageNeeds);
  needsTable('按身份群体', stats.cross.identityNeeds);
  rows.push([]);

  // ---------- v1.1 新增：付费洞察 ----------
  if (stats.payInsights) {
    const pi = stats.payInsights;
    rows.push(['七、付费洞察（第' + qno('q14') + '题多选实际付费经历 & 第' + qno('q33') + '题收费模式认知）']);
    rows.push(['指标', '人数', '占比(%)', '样本基数']);
    pi.items.forEach(it => rows.push([it.label, it.n, it.pct, pi.base]));
    rows.push(['完全不清楚付费模式（第' + qno('q33') + '题选D）', pi.q33.unclear.n, pi.q33.unclear.pct, pi.q33.base]);
    rows.push([]);
    rows.push(['第' + qno('q33') + '题 您是否清楚自己使用的AI工具属于免费版、会员版还是其他收费模式？']);
    rows.push(['选项', '人数', '占比(%)', '样本基数']);
    pi.q33.options.forEach(o => rows.push([o.k + '. ' + o.label, o.n, o.pct, pi.q33.base]));
    rows.push([]);
  }

  // ---------- v1.1 新增：交叉分析 ----------
  const crossCounts = (title, tbl, skipCols) => {
    if (!tbl) return;
    rows.push([title]);
    const cols = tbl.cols.filter(c => !skipCols || skipCols.indexOf(c.k) < 0);
    rows.push(['分组', '样本量', '作答基数'].concat(cols.map(c => c.label + '(人数)')));
    tbl.rows.forEach(r => rows.push([r.k + '. ' + r.label, r.n, r.base].concat(cols.map(c => {
      const cell = r.cells.find(x => x.k === c.k); return cell ? cell.n : 0;
    }))));
    rows.push([]);
  };
  rows.push(['八、交叉分析（v1.1 新增）']);
  rows.push([]);
  crossCounts('1. 年龄 × AI使用频率（第' + qno('q1') + '题 × 第' + qno('q8') + '题）', stats.cross.ageFreq);
  crossCounts('2. 身份 × 实际使用过的AI工具（第' + qno('q2') + '题 × 第' + qno('q7') + '题多选，仅列A-J十款工具）', stats.cross.identityTools, ['K', 'L', 'M']);
  const derivedCounts = (title, tbl) => {
    if (!tbl) return;
    rows.push([title]);
    rows.push(['分组', '样本量', '作答基数'].concat(tbl.colKeys.map(c => c.label + '(人数)')));
    tbl.rows.forEach(r => rows.push([r.k + '. ' + r.label, r.n, r.base].concat(r.cells.map(c => c.n))));
    rows.push([]);
  };
  derivedCounts('3. 使用频率 × 付费情况（第' + qno('q8') + '题 × 第' + qno('q14') + '题派生付费状态）', stats.cross.freqPaid);
  derivedCounts('4. AI认知 × 付费意愿（第' + qno('q5') + '题 × 第' + qno('q17') + '题派生）', stats.cross.awareWilling);
  crossCounts('5. 过去一年真实消费 × 可接受价格（第' + qno('q27') + '题 × 第' + qno('q28') + '题）', stats.cross.spendPrice);
  crossCounts('6. 不同年龄群体的AI服务方式偏好（第' + qno('q1') + '题 × 第' + qno('q29') + '题）', stats.cross.prefService);
  if (stats.cross.toolPayMode) {
    const t = stats.cross.toolPayMode;
    rows.push(['7. 不同AI工具的免费与付费使用方式分布（第' + qno('q7') + '题使用过 × 第' + qno('q12') + '题使用方式归类）']);
    rows.push(['AI工具', '使用人数', '有使用方式作答的人数'].concat(t.cats.map(c => c.label + '(人数)')));
    t.rows.forEach(r => rows.push([r.k + '. ' + r.label, r.n, r.base].concat(r.cells.map(c => c.n))));
    rows.push([]);
  }

  // ---------- v1.2 新增：填写时长与质量统计 ----------
  if (stats.timingStats) {
    const ts = stats.timingStats;
    rows.push(['九、填写时长与质量统计（v1.2 新增，仅统计正式有效答卷）']);
    rows.push([]);
    rows.push(['填写时长分布', '人数']);
    ts.elapsedBuckets.forEach(b => rows.push([b.label, b.n]));
    rows.push(['中位数（秒）', ts.elapsedMedianSeconds]);
    rows.push(['平均数（秒）', ts.elapsedMeanSeconds]);
    rows.push([]);
    rows.push(['有效活跃时长分布', '人数']);
    ts.activeBuckets.forEach(b => rows.push([b.label, b.n]));
    rows.push([]);
    if (ts.byBranch && ts.byBranch.length) {
      rows.push(['不同身份群体的填写时长对比', '样本量', '中位数（秒）', '平均数（秒）']);
      ts.byBranch.forEach(g => rows.push([g.label, g.n, g.medianSeconds, g.meanSeconds]));
      rows.push([]);
    }
    rows.push(['时间异常与待复核数量', '份数']);
    rows.push(['时间偏短', ts.anomaly.short]);
    rows.push(['时间偏长', ts.anomaly.long]);
    rows.push(['计时不完整', ts.anomaly.incomplete]);
    rows.push(['时间待复核', ts.anomaly.timeReview]);
    rows.push(['答案逻辑待复核', ts.anomaly.answerReview]);
    rows.push(['管理员标记待复核', ts.anomaly.manualReview]);
    rows.push(['综合待复核（去重）', ts.anomaly.overallReview]);
    rows.push(['口径说明', '质量标记仅辅助人工复核，不自动判定无效、不影响正式统计口径']);
    rows.push([]);
  }
  return rows;
}

function summaryToCSV(stats) {
  return toCSV(summaryRows(stats));
}

function summaryToXlsx(stats) {
  return buildXlsx([{ name: '统计汇总', rows: summaryRows(stats), colWidths: [34, 16, 14, 14, 12, 12] }]);
}

module.exports = { toCSV, recordsToRows, buildXlsx, recordsToXlsx, summaryRows, summaryToCSV, summaryToXlsx };
