# CamPrint Studio

**CamPrint Studio** is a CamScanner-style camera document scanning, perspective-rectification, print-quality enhancement, and direct printing web application. It transforms angled, unevenly lit, shadowy camera photos into crisp, structured, print-ready sheets directly in your browser.

---

## Key Features

- **Live Camera Capture & Multi-File Import (`src/components/CameraCapture.tsx`)**
  - Rear-camera `getUserMedia` capture with multi-camera switching, torch toggle, and `Space` shutter shortcut.
  - Real-time document edge outline preview using smoothed EMA corner tracking.
  - Drag-and-drop / multi-file photo upload and a built-in **Try Sample Document** generator (`src/lib/imaging/sampleDocument.ts`) for instant testing without a physical camera.
- **Interactive 4-Corner Crop & Perspective Rectification (`src/components/CropEditor.tsx`, `src/lib/imaging/perspective.ts`)**
  - Automatic document corner detection via Otsu bright-region segmentation, morphological text-suppression closing, convex hull extraction, and Sobel edge-alignment scoring (`src/lib/imaging/detectDocument.ts`).
  - Manual corner & edge-midpoint handles with convexity guard, **2.5× magnifier loupe**, 90° rotation, and target aspect snapping (`Auto`, `A4`, `Letter`, `Legal`, `A5`).
  - Exact 8×8 planar homography (`dst -> src` inverse warp) with bilinear interpolation.
- **Print-Quality Enhancement Pipeline (`src/lib/imaging/enhance.ts`, `src/components/EnhanceStudio.tsx`)**
  - **Morphological Illumination & Shadow Removal**: Estimates local lighting/shadows per RGB channel at coarse resolution and divides out uneven illumination so shadowed paper regions become uniformly bright before thresholding or color cleanup.
  - **4 Print Presets**:
    - **Print Clean**: Strips shadows, snaps near-neutral paper highlights to `#FFFFFF`, deepens black ink, preserves & subtly boosts colored stamps/logos/signatures, and sharpens text strokes.
    - **Crisp B&W**: Runs shadow removal first, then integral-image **Sauvola local adaptive thresholding** with an anti-aliased transition band for laser-sharp text.
    - **Grayscale Print**: Clean white-background monochrome print optimization.
    - **Original**: Perspective-corrected raw capture with optional contrast/brightness/sharpness adjustments.
  - **Before / After Split Slider** + fine deskew (`-5°` to `+5°`), paper whiteness, contrast, brightness, sharpness, and noise cleanup.
- **Multi-Page Print Center & Export (`src/components/PrintCenter.tsx`, `src/lib/export/pdfExport.ts`)**
  - True-scale print sheet preview supporting **A4**, **US Letter**, **US Legal**, and **A5** with **Auto / Portrait / Landscape** orientation, **0 / 8 / 15 / 25 mm** margins, **Fit / Fill** scaling, and optional page numbers.
  - **Direct Browser Printing**: Renders high-DPI (`2480px`) sheets into a dedicated `#print-sheets-root` container with dynamic `@page` size injection (`src/styles/print.css`), awaits `img.decode()` on every page, and launches `window.print()`.
  - **Print-Ready PDF & PNG Export**: Multi-page exact-millimeter PDF generation via `jsPDF` plus high-resolution PNG download.
- **Session Persistence (`src/lib/storage/sessionStore.ts`)**
  - Stores scanned page blobs and adjustments in `IndexedDB` (`camprint-studio-db`) with automatic in-memory fallback.

---

## Keyboard Shortcuts

- `Space` — Capture photo when live camera is active
- `Ctrl + P` / `Cmd + P` — Open Print Queue and prepare high-DPI print sheets

---

## Development & Testing

```bash
npm install
npm run dev      # Start local dev server
npm test         # Run Vitest unit tests (geometry, detection, enhancement, print layout)
npm run build    # Typecheck (tsc --noEmit) and build production bundle
```
