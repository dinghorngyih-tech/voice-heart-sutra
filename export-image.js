/**
 * 原生 Canvas 匯出「今日墨跡」1080×1920 直式紀念長圖（純 ESM）
 */

function wrapTextLines(ctx, text, maxWidth) {
  if (!text) return [];
  const paragraphs = String(text).split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    let current = '';
    for (const ch of Array.from(para)) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs} 時 ${remMins} 分 ${secs} 秒`;
  }
  return `${mins} 分 ${secs} 秒`;
}

function formatDisplayDate(isoString) {
  const d = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy} 年 ${mm} 月 ${dd} 日　${hh}:${mi}`;
}

/**
 * 匯出 PNG 紀念長圖並觸發下載
 * @param {Object} options
 * @param {string} options.sutraTitle
 * @param {string[]} options.paragraphs
 * @param {string} options.completedAt
 * @param {number} options.durationSec
 * @param {string} options.dedication
 * @param {string} options.note
 */
export async function exportInkImage(options) {
  const width = 1080;
  const height = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立 Canvas 繪圖環境');

  if (document.fonts && typeof document.fonts.ready === 'object') {
    try {
      await document.fonts.ready;
    } catch {
      // 使用備援字型
    }
  }

  const fontStacks = {
    chenyuluoyan: '"ChenYuluoyan", "LXGW WenKai TC", "DFKai-SB", "BiauKai", "Kaiti TC", serif',
    lxgw: '"LXGW WenKai TC", "DFKai-SB", "BiauKai", "Kaiti TC", serif',
    kaiti: '"DFKai-SB", "BiauKai", "Kaiti TC", "STKaiti", "LXGW WenKai TC", serif',
    xingkai: '"Zhi Mang Xing", "LXGW WenKai TC", "DFKai-SB", "BiauKai", serif',
    caoshu: '"Liu Jian Mao Cao", "Zhi Mang Xing", "LXGW WenKai TC", "DFKai-SB", serif',
    serif: '"Noto Serif TC", "PMingLiU", "MingLiU", "Songti TC", serif'
  };
  const fontStack = fontStacks[options.fontFamily] || fontStacks.kaiti;

  // 1. 宣紙漸層底色
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#F7F2E7');
  bg.addColorStop(0.55, '#EFE7D8');
  bg.addColorStop(1, '#E5DAC6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2. 宣紙細微纖維質感
  ctx.fillStyle = 'rgba(130, 108, 78, 0.045)';
  for (let i = 0; i < 650; i++) {
    const x = (i * 197.3) % width;
    const y = (i * 353.7) % height;
    const w = 1 + (i % 5);
    const h = 1;
    ctx.fillRect(x, y, w, h);
  }

  // 3. 傳統朱紅雙邊框
  ctx.strokeStyle = '#9E3A30';
  ctx.lineWidth = 5;
  ctx.strokeRect(52, 52, width - 104, height - 104);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(158, 58, 48, 0.55)';
  ctx.strokeRect(68, 68, width - 136, height - 136);

  // 4. 頂部標籤與標題
  ctx.textAlign = 'center';
  ctx.fillStyle = '#9E3A30';
  ctx.font = `500 30px ${fontStack}`;
  ctx.fillText('今 日 墨 跡', width / 2, 162);

  ctx.fillStyle = '#2B241E';
  ctx.font = `700 68px ${fontStack}`;
  const titleText = String(options.sutraTitle || '般若波羅蜜多心經').slice(0, 24);
  ctx.fillText(titleText, width / 2, 265);

  // 裝飾金線
  ctx.strokeStyle = '#B88B4A';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(220, 315);
  ctx.lineTo(width - 220, 315);
  ctx.stroke();

  // 5. 經文摘錄（橫排居中，保留舒朗行距）
  const paragraphs = Array.isArray(options.paragraphs) ? options.paragraphs : [];
  const fullExcerpt = paragraphs.slice(0, 4).join('\n');
  ctx.fillStyle = '#332A22';
  ctx.font = `400 38px ${fontStack}`;
  const excerptLines = wrapTextLines(ctx, fullExcerpt, width - 220).slice(0, 12);
  let y = 410;
  for (const line of excerptLines) {
    ctx.fillText(line, width / 2, y);
    y += 66;
  }

  // 若經文較長，加上省略提示
  if (paragraphs.length > 4) {
    ctx.fillStyle = '#8C7A64';
    ctx.font = `400 28px ${fontStack}`;
    ctx.fillText('⋯⋯ 全篇持誦圓滿 ⋯⋯', width / 2, y + 18);
    y += 72;
  } else {
    y += 32;
  }

  // 6. 迴向語與筆記區塊
  const cardTop = Math.max(y + 40, 1140);
  const cardHeight = 470;
  ctx.fillStyle = 'rgba(255, 252, 245, 0.72)';
  ctx.fillRect(110, cardTop, width - 220, cardHeight);
  ctx.strokeStyle = 'rgba(184, 139, 74, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(110, cardTop, width - 220, cardHeight);

  ctx.textAlign = 'left';
  let cy = cardTop + 68;
  ctx.fillStyle = '#9E3A30';
  ctx.font = `600 30px ${fontStack}`;
  ctx.fillText('迴向語', 156, cy);
  cy += 50;

  ctx.fillStyle = '#2B241E';
  ctx.font = `400 32px ${fontStack}`;
  const dedication = String(options.dedication || '願以此功德，普及於一切，我等與眾生，皆共成佛道。').slice(0, 120);
  for (const line of wrapTextLines(ctx, dedication, width - 312).slice(0, 3)) {
    ctx.fillText(line, 156, cy);
    cy += 48;
  }

  cy += 24;
  ctx.fillStyle = '#7A6751';
  ctx.font = `600 28px ${fontStack}`;
  ctx.fillText('抄經隨筆', 156, cy);
  cy += 46;

  ctx.fillStyle = '#4A3F35';
  ctx.font = `400 28px ${fontStack}`;
  const noteText = String(options.note || '靜心一刻，字字皆安。').slice(0, 200);
  for (const line of wrapTextLines(ctx, noteText, width - 312).slice(0, 3)) {
    ctx.fillText(line, 156, cy);
    cy += 42;
  }

  // 7. 底部日期、時長與朱文印章
  ctx.textAlign = 'left';
  ctx.fillStyle = '#5E4E3E';
  ctx.font = `400 28px ${fontStack}`;
  ctx.fillText(formatDisplayDate(options.completedAt), 120, 1735);
  ctx.fillText(`持誦時長：${formatDuration(options.durationSec)}`, 120, 1785);

  // 朱紅方印
  const sealSize = 112;
  const sealX = width - 120 - sealSize;
  const sealY = 1690;
  ctx.fillStyle = '#9E3A30';
  ctx.fillRect(sealX, sealY, sealSize, sealSize);
  ctx.strokeStyle = '#F7F2E7';
  ctx.lineWidth = 3;
  ctx.strokeRect(sealX + 8, sealY + 8, sealSize - 16, sealSize - 16);
  ctx.fillStyle = '#F7F2E7';
  ctx.textAlign = 'center';
  ctx.font = `700 40px ${fontStack}`;
  ctx.fillText('圓', sealX + sealSize * 0.68, sealY + 48);
  ctx.fillText('滿', sealX + sealSize * 0.68, sealY + 90);
  ctx.fillText('心', sealX + sealSize * 0.32, sealY + 48);
  ctx.fillText('安', sealX + sealSize * 0.32, sealY + 90);

  // 轉為 Blob 觸發下載
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('圖片產生失敗');

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const dateTag = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `今日墨跡-${options.sutraId || 'sutra'}-${dateTag}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
