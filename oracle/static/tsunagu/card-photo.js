"use strict";

(() => {
  const outputLimit = 1600;
  const sourceLimit = 2048;
  // Detector coordinates can lie slightly outside the paper edge.
  const cropInset = 0.008;

  function sizeWithinLimit(width, height, limit) {
    const scale = Math.min(1, limit / Math.max(width, height));
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  }

  function newCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    return { canvas, context };
  }

  function distance(first, second) {
    return Math.hypot(second.x - first.x, second.y - first.y);
  }

  function cardProjection(corners, width, height) {
    if (!Array.isArray(corners) || corners.length !== 4 || corners.some((point) =>
      !point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      point.x < 0 || point.x > width || point.y < 0 || point.y > height
    )) return null;

    for (let index = 0; index < 4; index++) {
      const first = corners[index];
      const second = corners[(index + 1) % 4];
      const third = corners[(index + 2) % 4];
      const cross = (second.x - first.x) * (third.y - second.y) -
        (second.y - first.y) * (third.x - second.x);
      if (cross <= 1 || distance(first, second) < 8) return null;
    }

    const [topLeft, topRight, bottomRight, bottomLeft] = corners;
    // Map a unit rectangle to the four source corners, then sample the source for each output pixel.
    const rightX = topRight.x - bottomRight.x;
    const rightY = topRight.y - bottomRight.y;
    const bottomX = bottomLeft.x - bottomRight.x;
    const bottomY = bottomLeft.y - bottomRight.y;
    const differenceX = topLeft.x - topRight.x + bottomRight.x - bottomLeft.x;
    const differenceY = topLeft.y - topRight.y + bottomRight.y - bottomLeft.y;
    const determinant = rightX * bottomY - rightY * bottomX;
    const g = (differenceX * bottomY - differenceY * bottomX) / determinant;
    const h = (rightX * differenceY - rightY * differenceX) / determinant;
    const minDepth = 1 + Math.min(0, g) + Math.min(0, h);
    if (!Number.isFinite(minDepth) || minDepth < 0.1) return null;

    return {
      width: (distance(topLeft, topRight) + distance(bottomLeft, bottomRight)) / 2,
      height: (distance(topLeft, bottomLeft) + distance(topRight, bottomRight)) / 2,
      a: topRight.x - topLeft.x + g * topRight.x,
      b: bottomLeft.x - topLeft.x + h * bottomLeft.x,
      c: topLeft.x,
      d: topRight.y - topLeft.y + g * topRight.y,
      e: bottomLeft.y - topLeft.y + h * bottomLeft.y,
      f: topLeft.y,
      g,
      h,
    };
  }

  function warpCard(source, projection) {
    const [sourceWidth, sourceHeight] = sizeWithinLimit(source.width, source.height, sourceLimit);
    const scaleX = sourceWidth / source.width;
    const scaleY = sourceHeight / source.height;

    const input = newCanvas(sourceWidth, sourceHeight);
    input.context.drawImage(source, 0, 0, sourceWidth, sourceHeight);
    const pixels = input.context.getImageData(0, 0, sourceWidth, sourceHeight).data;
    const cropScale = 1 - 2 * cropInset;
    const [width, height] = sizeWithinLimit(
      projection.width * scaleX * cropScale, projection.height * scaleY * cropScale, outputLimit,
    );
    const output = newCanvas(width, height);
    const image = output.context.createImageData(width, height);
    const data = image.data;
    const { a, b, c, d, e, f, g, h } = projection;

    let target = 0;
    for (let row = 0; row < height; row++) {
      const v = cropInset + cropScale * (row + 0.5) / height;
      const rowX = b * v + c;
      const rowY = e * v + f;
      const depth = h * v + 1;
      for (let column = 0; column < width; column++) {
        const u = cropInset + cropScale * (column + 0.5) / width;
        const denominator = g * u + depth;
        const sourceX = Math.max(0, Math.min(sourceWidth - 1, (a * u + rowX) / denominator * scaleX));
        const sourceY = Math.max(0, Math.min(sourceHeight - 1, (d * u + rowY) / denominator * scaleY));
        const x = Math.floor(sourceX);
        const y = Math.floor(sourceY);
        const right = Math.min(x + 1, sourceWidth - 1);
        const bottom = Math.min(y + 1, sourceHeight - 1);
        const leftWeight = 1 - (sourceX - x);
        const topWeight = 1 - (sourceY - y);
        const topLeft = 4 * (y * sourceWidth + x);
        const topRight = 4 * (y * sourceWidth + right);
        const bottomLeft = 4 * (bottom * sourceWidth + x);
        const bottomRight = 4 * (bottom * sourceWidth + right);
        for (let channel = 0; channel < 3; channel++) {
          const above = pixels[topLeft + channel] * leftWeight + pixels[topRight + channel] * (1 - leftWeight);
          const below = pixels[bottomLeft + channel] * leftWeight + pixels[bottomRight + channel] * (1 - leftWeight);
          data[target++] = above * topWeight + below * (1 - topWeight);
        }
        data[target++] = 255;
      }
    }
    return { ...output, image };
  }

  function percentile(histogram, count, fraction) {
    let remaining = count * fraction;
    for (let value = 0; value < histogram.length; value++) {
      remaining -= histogram[value];
      if (remaining <= 0) return value;
    }
    return 255;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function adjustment(value) {
    return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
  }

  function measureLighting({ data, width, height }, correctShadows) {
    const luma = new Uint8Array(width * height);
    const histogram = new Uint32Array(256);
    const columns = Math.max(1, Math.min(8, Math.round(width / 145)));
    const rows = Math.max(1, Math.min(8, Math.round(height / 145)));
    const tiles = correctShadows && columns * rows > 1 ? Array.from(
      { length: columns * rows },
      () => ({ histogram: new Uint32Array(256), neutral: 0, count: 0 }),
    ) : [];
    let samples = 0;
    let neutral = 0;
    for (let row = 0, index = 0, color = 0; row < height; row++) {
      const tileStart = Math.floor(row * rows / height) * columns;
      for (let column = 0; column < width; column++, index++, color += 4) {
        const red = data[color];
        const green = data[color + 1];
        const blue = data[color + 2];
        const value = (77 * red + 150 * green + 29 * blue) >> 8;
        luma[index] = value;
        // Stagger the sample by row to avoid following the printed strokes.
        if ((column & 3) !== (row & 3) && column !== 0) continue;
        histogram[value]++;
        samples++;
        const nearNeutral = Math.max(red, green, blue) - Math.min(red, green, blue) <= 32;
        if (nearNeutral) neutral++;
        if (tiles.length) {
          const tile = tiles[tileStart + Math.floor(column * columns / width)];
          tile.count++;
          if (nearNeutral) {
            tile.histogram[value]++;
            tile.neutral++;
          }
        }
      }
    }
    const ink = percentile(histogram, samples, 0.02);
    const center = percentile(histogram, samples, 0.5);
    const paper = percentile(histogram, samples, 0.88);
    const lightPaper = paper >= 137 && center >= 87 && neutral >= samples * 0.58;
    return { luma, ink, center, paper, lightPaper, tiles, rows, columns };
  }

  function lightingMap({ tiles, rows, columns, paper }) {
    const target = Math.min(232, paper);
    const shade = tiles.map((tile) => {
      if (tile.neutral < tile.count * 0.6 || !tile.neutral) return 0;
      const localPaper = percentile(tile.histogram, tile.neutral, 0.82);
      return clamp((target - localPaper - 6) * 0.72, 0, 35);
    });
    return shade.map((value, index) => {
      const row = Math.floor(index / columns);
      const column = index % columns;
      const left = column > 0 ? shade[index - 1] : value;
      const right = column < columns - 1 ? shade[index + 1] : value;
      const above = row > 0 ? shade[index - columns] : value;
      const below = row < rows - 1 ? shade[index + columns] : value;
      return (4 * value + left + right + above + below) / 8;
    });
  }

  function adjustTone(image, correctShadows, adjustments) {
    const { data, width, height } = image;
    const lighting = measureLighting(image, correctShadows);
    const { luma, ink, center, paper, lightPaper, rows, columns } = lighting;
    const shadowLift = lightPaper ? lightingMap(lighting) : [];
    const hasShadows = shadowLift.some((value) => value > 0);
    const strength = adjustment(adjustments?.sharpness);
    const sharpness = 0.43 + 0.19 * strength;
    const sharpenLimit = 11 + 5 * strength;
    const contrast = (lightPaper ? clamp((169 - paper + ink) / 500, 0.045, 0.21) : 0.065) +
      0.17 * adjustment(adjustments?.contrast);
    const pivot = lightPaper ? clamp(paper - 25, 108, 169) : center;
    const lift = (lightPaper ? clamp((237 - paper) * 0.58, 0, 46) : clamp((195 - paper) * 0.14, 0, 13)) +
      24 * adjustment(adjustments?.brightness);
    const highlightRange = Math.max(48, lift + 6);
    const tone = new Float32Array(256);
    const shadowMask = new Float32Array(256);
    for (let value = 0; value < tone.length; value++) {
      const headroom = Math.min(1, value / 145, (255 - value) / highlightRange);
      tone[value] = contrast * (value - pivot) + lift * headroom;
      shadowMask[value] = clamp((value - 23) / 105, 0, 1) * Math.min(1, (255 - value) / 42);
    }

    const leftTile = new Uint8Array(width);
    const horizontalWeight = new Float32Array(width);
    const rowLift = new Float32Array(columns + 1);
    if (hasShadows) {
      for (let column = 0; column < width; column++) {
        const position = clamp((column + 0.5) * columns / width - 0.5, 0, columns - 1);
        leftTile[column] = Math.floor(position);
        horizontalWeight[column] = position - leftTile[column];
      }
    }
    for (let row = 0, index = 0; row < height; row++) {
      if (hasShadows) {
        const position = clamp((row + 0.5) * rows / height - 0.5, 0, rows - 1);
        const top = Math.floor(position);
        const bottom = Math.min(top + 1, rows - 1);
        const weight = position - top;
        // Interpolate vertically once per row, then blend the neighboring tiles per pixel.
        for (let tile = 0; tile < columns; tile++) {
          const above = shadowLift[top * columns + tile];
          const below = shadowLift[bottom * columns + tile];
          rowLift[tile] = above + (below - above) * weight;
        }
        rowLift[columns] = rowLift[columns - 1];
      }
      for (let column = 0; column < width; column++, index++) {
        const value = luma[index];
        let brightenShadow = 0;
        if (hasShadows) {
          const left = leftTile[column];
          const near = rowLift[left];
          const far = rowLift[left + 1];
          brightenShadow = shadowMask[value] * (near + (far - near) * horizontalWeight[column]);
        }
        let sharpen = 0;
        if (row > 0 && row < height - 1 && column > 0 && column < width - 1) {
          const above = index - width;
          const below = index + width;
          const adjacent = luma[index - 1] + luma[index + 1] + luma[above] + luma[below];
          const diagonal = luma[above - 1] + luma[above + 1] + luma[below - 1] + luma[below + 1];
          const detail = value - (2 * adjacent + diagonal) / 12;
          const threshold = value < 75 ? 7 : 4;
          sharpen = Math.sign(detail) * clamp((Math.abs(detail) - threshold) * sharpness, 0, sharpenLimit);
        }
        const color = index * 4;
        const red = data[color];
        const green = data[color + 1];
        const blue = data[color + 2];
        const lowest = Math.min(red, green, blue);
        const highest = Math.max(red, green, blue);
        // Preserve the differences between channels, with a gentler correction on saturated colors.
        const colorWeight = 1 - Math.min(0.66, (highest - lowest) / 210);
        const tonalChange = Math.min((255 - value) * 0.86, tone[value] + brightenShadow);
        const change = clamp(tonalChange * colorWeight + sharpen, -lowest, 255 - highest);
        data[color] = red + change;
        data[color + 1] = green + change;
        data[color + 2] = blue + change;
      }
    }
  }

  function process(source, corners = null, adjustments = null) {
    const projection = cardProjection(corners, source.width, source.height);
    let result = projection ? warpCard(source, projection) : null;
    if (!result) {
      const [width, height] = sizeWithinLimit(source.width, source.height, outputLimit);
      result = newCanvas(width, height);
      result.context.drawImage(source, 0, 0, width, height);
      result.image = result.context.getImageData(0, 0, width, height);
    }
    adjustTone(result.image, Boolean(projection), adjustments);
    result.context.putImageData(result.image, 0, 0);
    return result.canvas;
  }

  window.tsunaguCardPhoto = { process };
})();
