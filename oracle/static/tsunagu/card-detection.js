"use strict";

(() => {
  const sampleCount = 21;
  const slopes = [-0.14, -0.09, -0.045, 0, 0.045, 0.09, 0.14];

  function findEdges(luma, across, along, guideStart, guideSpan, acrossCenter, side, vertical) {
    const outward = 0.05 * guideSpan;
    const inward = 0.17 * guideSpan;
    const from = Math.max(3, Math.ceil(acrossCenter - (side < 0 ? outward : inward)));
    const to = Math.min(across - 4, Math.floor(acrossCenter + (side < 0 ? inward : outward)));
    const alongCenter = guideStart + along / 2;
    const steps = Array.from({ length: sampleCount }, (_, i) => (
      Math.round(guideStart + along * (0.23 + 0.54 * i / (sampleCount - 1)))
    ));
    const best = { positive: null, negative: null };
    const acrossStride = vertical ? 1 : luma.width;
    const alongStride = vertical ? luma.width : 1;

    for (let offset = from; offset <= to; offset++) {
      for (const slope of slopes) {
        let positive = 0;
        let negative = 0;
        let positiveStrength = 0;
        let negativeStrength = 0;
        for (const step of steps) {
          const edge = Math.round(offset + slope * (step - alongCenter));
          if (edge < 2 || edge + 2 >= across) continue;
          const pixel = edge * acrossStride + step * alongStride;
          const delta = luma.pixels[pixel + 2 * acrossStride] - luma.pixels[pixel - 2 * acrossStride];
          if (delta >= 15) {
            positive++;
            positiveStrength += Math.min(delta, 52);
          } else if (delta <= -15) {
            negative++;
            negativeStrength += Math.min(-delta, 52);
          }
        }
        const distancePenalty = 3 * Math.abs(offset - acrossCenter) / guideSpan + Math.abs(slope);
        if (positive >= 14 && negative <= 2) {
          const score = positive + positiveStrength / 52 - distancePenalty;
          if (score > (best.positive?.score ?? 0)) best.positive = { offset, slope, score };
        }
        if (negative >= 14 && positive <= 2) {
          const score = negative + negativeStrength / 52 - distancePenalty;
          if (score > (best.negative?.score ?? 0)) best.negative = { offset, slope, score };
        }
      }
    }
    return best;
  }

  function intersect(vertical, horizontal, centerX, centerY) {
    const x = (vertical.offset + vertical.slope *
      (horizontal.offset - centerY - horizontal.slope * centerX)) /
      (1 - vertical.slope * horizontal.slope);
    return { x, y: horizontal.offset + horizontal.slope * (x - centerX) };
  }

  function hasPrintedDetail(luma, { x, y, width, height }) {
    const detail = new Uint16Array(15);
    const startX = Math.ceil(x + width * 0.14);
    const startY = Math.ceil(y + height * 0.16);
    const endX = Math.floor(x + width * 0.86);
    const endY = Math.floor(y + height * 0.84);
    let contrast = 0;

    for (let row = startY; row < endY; row++) {
      const cellRow = Math.floor(3 * (row - startY) / (endY - startY));
      for (let column = startX; column < endX; column++) {
        const index = row * luma.width + column;
        const value = luma.pixels[index];
        const horizontal = Math.abs(value - luma.pixels[index + 1]);
        const vertical = Math.abs(value - luma.pixels[index + luma.width]);
        if (Math.max(horizontal, vertical) < 20) continue;
        const cellColumn = Math.floor(5 * (column - startX) / (endX - startX));
        detail[cellRow * 5 + cellColumn]++;
        contrast++;
      }
    }
    const area = (endX - startX) * (endY - startY);
    return contrast >= 12 && contrast < area * 0.44 && detail.filter((count) => count >= 4).length >= 2;
  }

  function rectangle(edges, centerX, centerY, guide) {
    const [left, right, top, bottom] = edges;
    if (!left || !right || !top || !bottom) return null;
    const widthAtCenter = right.offset - left.offset;
    const heightAtCenter = bottom.offset - top.offset;
    if (widthAtCenter < guide.width * 0.72 || heightAtCenter < guide.height * 0.69) return null;
    const relativeRatio = (widthAtCenter / heightAtCenter) / (guide.width / guide.height);
    if (relativeRatio < 0.79 || relativeRatio > 1.24) return null;

    const corners = [
      intersect(left, top, centerX, centerY),
      intersect(right, top, centerX, centerY),
      intersect(right, bottom, centerX, centerY),
      intersect(left, bottom, centerX, centerY),
    ];
    const x = Math.min(...corners.map((corner) => corner.x));
    const y = Math.min(...corners.map((corner) => corner.y));
    const endX = Math.max(...corners.map((corner) => corner.x));
    const endY = Math.max(...corners.map((corner) => corner.y));
    if (x < guide.x - guide.width * 0.05 || endX > guide.x + guide.width * 1.05 ||
      y < guide.y - guide.height * 0.07 || endY > guide.y + guide.height * 1.07) return null;
    return { x, y, width: endX - x, height: endY - y, corners };
  }

  function luminance({ data, width, height }) {
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) {
      const offset = i * 4;
      pixels[i] = (77 * data[offset] + 150 * data[offset + 1] + 29 * data[offset + 2]) >> 8;
    }
    return { pixels, width, height };
  }

  function hasOutline({ pixels, width, height }, corners, polarity) {
    const margin = 4;
    if (corners.some(({ x, y }) => x < margin || y < margin ||
      x >= width - margin || y >= height - margin)) return false;

    return corners.every((from, index) => {
      const to = corners[(index + 1) % corners.length];
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      const normalX = -3 * dy / length;
      const normalY = 3 * dx / length;
      let supported = 0;
      for (let step = 1; step < 16; step++) {
        const x = from.x + dx * step / 16;
        const y = from.y + dy * step / 16;
        const inside = pixels[Math.round(y + normalY) * width + Math.round(x + normalX)];
        const outside = pixels[Math.round(y - normalY) * width + Math.round(x - normalX)];
        if ((inside - outside) * polarity >= 13) supported++;
      }
      return supported >= 12;
    });
  }

  function detectInGuide(luma, guide, requireOutline = false) {
    const { width, height } = luma;
    const { x, y, width: guideWidth, height: guideHeight } = guide;
    if (guideWidth < 48 || guideHeight < 30 || x < 3 || y < 3 ||
      x + guideWidth > width - 3 || y + guideHeight > height - 3) return null;
    const left = findEdges(luma, width, guideHeight, y, guideWidth, x, -1, true);
    if (!left.positive && !left.negative) return null;
    const right = findEdges(luma, width, guideHeight, y, guideWidth, x + guideWidth, 1, true);
    if (!(left.positive && right.negative) && !(left.negative && right.positive)) return null;
    const top = findEdges(luma, height, guideWidth, x, guideHeight, y, -1, false);
    const bottom = findEdges(luma, height, guideWidth, x, guideHeight, y + guideHeight, 1, false);
    const alternatives = [
      [left.positive, right.negative, top.positive, bottom.negative],
      [left.negative, right.positive, top.negative, bottom.positive],
    ];
    const centerX = x + guideWidth / 2;
    const centerY = y + guideHeight / 2;
    for (const [index, edges] of alternatives.entries()) {
      const card = rectangle(edges, centerX, centerY, guide);
      if (card && (!requireOutline || hasOutline(luma, card.corners, index === 0 ? 1 : -1)) &&
        hasPrintedDetail(luma, card)) return card;
    }
    return null;
  }

  // The bounds and four corners are in sample pixels, clockwise from the top left.
  function detectCard(image, guide) {
    return detectInGuide(luminance(image), guide);
  }

  function similarBounds(previous, current) {
    return Math.abs(previous.x - current.x) < previous.width * 0.08 &&
      Math.abs(previous.y - current.y) < previous.height * 0.08 &&
      Math.abs(previous.width - current.width) < previous.width * 0.12 &&
      Math.abs(previous.height - current.height) < previous.height * 0.12;
  }

  // Search a small set of frames around the centre. When distinct objects fit, keep the whole photo.
  function detectPhoto(image) {
    const luma = luminance(image);
    let best = null;
    for (const ratio of [1.65, 1 / 1.65]) {
      const maxWidth = Math.min(image.width, image.height * ratio) * 0.92;
      for (const scale of [1, 0.84, 0.70, 0.58]) {
        const width = maxWidth * scale;
        const height = width / ratio;
        for (const offsetX of [0, -0.09, 0.09]) {
          for (const offsetY of [0, -0.09, 0.09]) {
            const card = detectInGuide(luma, {
              x: (image.width - width) / 2 + offsetX * width,
              y: (image.height - height) / 2 + offsetY * height,
              width,
              height,
            }, true);
            if (!card) continue;
            if (best && !similarBounds(best, card)) return null;
            if (!best || card.width * card.height > best.width * best.height) best = card;
          }
        }
      }
    }
    return best;
  }

  window.tsunaguCardDetection = { detectCard, detectPhoto };
})();
