export interface CanvasVideoTransform {
  translateX: number;
  translateY: number;
  scale: number;
  rotation: number;
  pivotX?: number;
  pivotY?: number;
}

export function drawTransformedMedia(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  outputWidth: number,
  outputHeight: number,
  drawWidth: number,
  drawHeight: number,
  transform: CanvasVideoTransform,
): void {
  const x = (outputWidth - drawWidth) / 2;
  const y = (outputHeight - drawHeight) / 2;
  const pivotX = x + drawWidth * ((transform.pivotX ?? 50) / 100);
  const pivotY = y + drawHeight * ((transform.pivotY ?? 50) / 100);
  const translateX = transform.translateX * drawWidth / 100;
  const translateY = transform.translateY * drawHeight / 100;

  ctx.save();
  ctx.translate(pivotX + translateX, pivotY + translateY);
  ctx.scale(transform.scale, transform.scale);
  ctx.rotate(transform.rotation * Math.PI / 180);
  ctx.drawImage(source, x - pivotX, y - pivotY, drawWidth, drawHeight);
  ctx.restore();
}
