import sharp from "sharp";
import { mkdir } from "fs/promises";
import { join, resolve } from "path";

const SIZES = [16, 32, 48, 128];

async function main() {
  const rootDir = resolve(import.meta.dirname, "..");
  const logoFile = join(rootDir, "logo", "richkobe-bookmarks.svg");
  const publicIconsDir = join(rootDir, "public", "icons");
  await mkdir(publicIconsDir, { recursive: true });

  for (const size of SIZES) {
    const outputPath = join(publicIconsDir, `icon${size}.png`);
    await sharp(logoFile)
      .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toFile(outputPath);
    console.log(`✓ 生成 icon${size}.png`);
  }

  console.log("图标生成完成！");
}

await main();
