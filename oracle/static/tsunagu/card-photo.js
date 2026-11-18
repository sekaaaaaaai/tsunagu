"use strict";

(() => {
  const outputLimit = 1600;
  const sourceLimit = 2048;
  const cropMargin = 0.016;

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
    const minDepth = 1 + Math.min(-g * cropMargin, g * (1 + cropMargin)) +
      Math.min(-h * cropMargin, h * (1 + cropMargin));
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
    const marginScale = 1 + 2 * cropMargin;
    const [width, height] = sizeWithinLimit(
      projection.width * scaleX * marginScale, projection.height * scaleY * marginScale, outputLimit,
    );
    const output = newCanvas(width, height);
    const image = output.context.createImageData(width, height);
    const data = image.data;
    const { a, b, c, d, e, f, g, h } = projection;

    let target = 0;
    for (let row = 0; row < height; row++) {
      const v = marginScale * (row + 0.5) / height - cropMargin;
      const rowX = b * v + c;
      const rowY = e * v + f;
      const depth = h * v + 1;
      for (let column = 0; column < width; column++) {
        const u = marginScale * (column + 0.5) / width - cropMargin;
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

  function adjustTone({ data, width, height }) {
    const luma = new Uint8Array(width * height);
    const histogram = new Uint32Array(256);
    let samples = 0;
    for (let index = 0, color = 0; index < luma.length; index++, color += 4) {
      const value = (77 * data[color] + 150 * data[color + 1] + 29 * data[color + 2]) >> 8;
      luma[index] = value;
      if (index % 4 === 0) {
        histogram[value]++;
        samples++;
      }
    }
    const shadow = percentile(histogram, samples, 0.015);
    const middle = percentile(histogram, samples, 0.5);
    const highlight = percentile(histogram, samples, 0.985);
    const darkPaper = middle < 105;
    const contrast = Math.min(darkPaper ? 0.12 : 0.23, Math.max(0, (190 - highlight + shadow) / 550));
    const pivot = darkPaper ? Math.max(50, middle) : Math.min(168, Math.max(106, middle));
    const lift = darkPaper ? 3 : Math.max(0, Math.min(25, (241 - highlight) * 0.42));
    const tone = new Uint8ClampedArray(256);
    for (let value = 0; value < tone.length; value++) {
      const headroom = Math.min(1, value / 160, (255 - value) / 60);
      tone[value] = value + contrast * (value - pivot) + lift * headroom;
    }

    for (let row = 0, index = 0; row < height; row++) {
      for (let column = 0; column < width; column++, index++) {
        const value = luma[index];
        let detail = 0;
        if (row > 0 && row < height - 1 && column > 0 && column < width - 1) {
          detail = value - (luma[index - 1] + luma[index + 1] + luma[index - width] + luma[index + width]) / 4;
        }
        const sharpen = Math.abs(detail) > 6 ? Math.max(-8, Math.min(8, detail * 0.18)) : 0;
        const color = index * 4;
        const red = data[color];
        const green = data[color + 1];
        const blue = data[color + 2];
        // Shift channels together to keep the color of logos and colored paper.
        const change = Math.max(-Math.min(red, green, blue),
          Math.min(255 - Math.max(red, green, blue), tone[value] - value + sharpen));
        data[color] = red + change;
        data[color + 1] = green + change;
        data[color + 2] = blue + change;
      }
    }
  }

  function process(source, corners = null) {
    const projection = cardProjection(corners, source.width, source.height);
    let result = projection ? warpCard(source, projection) : null;
    if (!result) {
      const [width, height] = sizeWithinLimit(source.width, source.height, outputLimit);
      result = newCanvas(width, height);
      result.context.drawImage(source, 0, 0, width, height);
      result.image = result.context.getImageData(0, 0, width, height);
    }
    adjustTone(result.image);
    result.context.putImageData(result.image, 0, 0);
    return result.canvas;
  }

  window.tsunaguCardPhoto = { process };
})();
