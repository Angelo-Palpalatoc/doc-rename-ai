export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function detectorSize(width: number, height: number) {
  const ratio = Math.min(1, 736 / Math.max(width, height));
  const align = (n: number) => Math.max(32, Math.round(n * ratio / 32) * 32);
  return [align(width), align(height)] as const;
}

// PaddleOCR uses BGR, planar channels, and zero padding after normalization.
export function normalize(image: ImageData, detector: boolean, stride = image.width) {
  const { width, height, data } = image;
  const plane = stride * height;
  const output = new Float32Array(plane * 3);
  for (let c = 0; c < 3; c++) {
    const mean = detector ? [0.485, 0.456, 0.406][c] : 0.5;
    const std = detector ? [0.229, 0.224, 0.225][c] : 0.5;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = data[4 * (y * width + x) + 2 - c];
        output[c * plane + y * stride + x] = (pixel / 255 - mean) / std;
      }
    }
  }
  return output;
}

// Flood-fill the DB probability map. Expand shrunk regions before cropping
// from the original bitmap, retaining resolution for small text.
export function detectBoxes(map: Float32Array, width: number, height: number): Box[] {
  if (map.length !== width * height) throw new Error("Unexpected detector output shape.");
  const visited = new Uint8Array(map.length);
  const queue = new Int32Array(map.length);
  const boxes: Box[] = [];
  for (let start = 0; start < map.length; start++) {
    if (visited[start] || !(map[start] > 0.3)) continue;
    let left = width, right = 0, top = height, bottom = 0, sum = 0;
    let count = 0;
    function add(index: number) {
      if (!visited[index] && map[index] > 0.3) {
        visited[index] = 1;
        queue[count++] = index;
      }
    }
    add(start);
    for (let i = 0; i < count; i++) {
      const p = queue[i];
      const x = p % width;
      const y = Math.floor(p / width);
      sum += map[p];
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let row = Math.max(y - 1, 0); row <= Math.min(y + 1, height - 1); row++) {
        for (let col = Math.max(x - 1, 0); col <= Math.min(x + 1, width - 1); col++) {
          add(row * width + col);
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (Math.min(w, h) < 3 || sum / count < 0.5) continue;
    const pad = Math.ceil(1.5 * w * h / (2 * (w + h)));
    const x = Math.max(0, left - pad), y = Math.max(0, top - pad);
    boxes.push({
      x, y, width: Math.min(width, right + pad + 1) - x,
      height: Math.min(height, bottom + pad + 1) - y,
    });
    if (boxes.length > 1000) throw new Error("Too many text regions. Crop the image and retry.");
  }
  boxes.sort((a, b) => a.y - b.y);
  for (let i = 0; i < boxes.length;) {
    let end = i + 1;
    while (end < boxes.length && boxes[end].y - boxes[i].y < 6) end++;
    const line = boxes.slice(i, end).sort((a, b) => a.x - b.x);
    boxes.splice(i, line.length, ...line);
    i = end;
  }
  return boxes;
}

export function decodeCtc(scores: Float32Array, classes: number, dict: string[]) {
  return decodeCtcWithConfidence(scores, classes, dict).text;
}

export function decodeCtcWithConfidence(scores: Float32Array, classes: number, dict: string[]) {
  const symbols = ["", ...dict];
  if (symbols.length + 1 === classes) symbols.push(" ");
  if (classes !== symbols.length || scores.length % classes) {
    throw new Error("Recognition model and dictionary do not match.");
  }
  let previous = 0, text = "", total = 0, emitted = 0;
  for (let t = 0; t < scores.length; t += classes) {
    let best = 0;
    let sum = 0, bounded = true;
    for (let i = 0; i < classes; i++) {
      const value = scores[t + i];
      if (!Number.isFinite(value)) throw new Error("Invalid OCR recognition score.");
      if (value < 0 || value > 1) bounded = false;
      sum += value;
      if (value > scores[t + best]) best = i;
    }
    if (best && best !== previous) {
      text += symbols[best];
      emitted++;
      const peak = scores[t + best];
      // Preserve normalized model outputs. For logits, subtract the maximum before exp.
      if (bounded && Math.abs(sum - 1) < 1e-5) {
        total += peak;
      } else {
        let denominator = 0;
        for (let i = 0; i < classes; i++) denominator += Math.exp(scores[t + i] - peak);
        total += 1 / denominator;
      }
    }
    previous = best;
  }
  return { text: text.trim(), confidence: emitted ? total / emitted : 0 };
}
