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
      intersect(left, bottom, centerX, centerY),
      intersect(right, bottom, centerX, centerY),
    ];
    const x = Math.min(...corners.map((corner) => corner.x));
    const y = Math.min(...corners.map((corner) => corner.y));
    const endX = Math.max(...corners.map((corner) => corner.x));
    const endY = Math.max(...corners.map((corner) => corner.y));
    if (x < guide.x - guide.width * 0.05 || endX > guide.x + guide.width * 1.05 ||
      y < guide.y - guide.height * 0.07 || endY > guide.y + guide.height * 1.07) return null;
    return { x, y, width: endX - x, height: endY - y };
  }

  // Bounds and the returned rectangle use the pixels of the same sampled frame.
  function detectCard({ data, width, height }, guide) {
    const { x, y, width: guideWidth, height: guideHeight } = guide;
    if (guideWidth < 48 || guideHeight < 30 || x < 3 || y < 3 ||
      x + guideWidth > width - 3 || y + guideHeight > height - 3) return null;
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) {
      const offset = i * 4;
      pixels[i] = (77 * data[offset] + 150 * data[offset + 1] + 29 * data[offset + 2]) >> 8;
    }
    const luma = { pixels, width };
    const left = findEdges(luma, width, guideHeight, y, guideWidth, x, -1, true);
    const right = findEdges(luma, width, guideHeight, y, guideWidth, x + guideWidth, 1, true);
    const top = findEdges(luma, height, guideWidth, x, guideHeight, y, -1, false);
    const bottom = findEdges(luma, height, guideWidth, x, guideHeight, y + guideHeight, 1, false);
    const alternatives = [
      [left.positive, right.negative, top.positive, bottom.negative],
      [left.negative, right.positive, top.negative, bottom.positive],
    ];
    const centerX = x + guideWidth / 2;
    const centerY = y + guideHeight / 2;
    for (const edges of alternatives) {
      const card = rectangle(edges, centerX, centerY, guide);
      if (card && hasPrintedDetail(luma, card)) return card;
    }
    return null;
  }

  window.tsunaguCardDetection = { detectCard };
})();
