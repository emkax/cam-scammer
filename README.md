# CamPrint

**CamPrint** is a CamScanner-style web app: photograph a document, straighten it, clean it up, and print it or save it as a PDF, all in the browser. Nothing is uploaded anywhere.

The interface is a warm, light, four-step flow: **Scan → Crop → Look → Print**.

---

## How it works

1. **Scan** (`src/components/CameraCapture.tsx`)
   - Rear camera with a live outline of the page, a single shutter button, and camera switch / torch buttons when the device has them.
   - Takes a full-resolution still through the `ImageCapture` API where supported (video frames are usually limited to ~2 MP), and falls back to the current video frame otherwise.
   - Add one or more existing photos, drag and drop, or use **Try a sample**. Several photos at once are added straight to the document.
2. **Crop** (`src/components/CropEditor.tsx`)
   - Page edges are found automatically. Drag corners or sides to adjust, with a magnifier while dragging a corner.
   - Rotate, re-run edge finding, use the whole photo, or force a page shape (A4, Letter, Legal, A5).
3. **Look** (`src/components/EnhanceStudio.tsx`)
   - Four looks with live thumbnails: **Clean**, **Black & white**, **Grayscale**, **Original**.
   - Hold the compare button to see the unprocessed photo. Optional fine-tune panel for brightness, contrast, paper whiteness, sharpness, straightening (±5°) and grain reduction.
4. **Print** (`src/components/PrintCenter.tsx`)
   - Page grid previewed on the chosen paper, with reorder, edit and remove actions.
   - Paper size, orientation, margins, fit/fill and page numbers.
   - **Print** renders every page at 300 dpi and prints it on exactly sized sheets. Mixed portrait/landscape jobs get a matching named `@page` per sheet. You can also **Save as PDF** (jsPDF) or save one page as a PNG.

Pages and print settings are kept in IndexedDB / localStorage (`src/lib/storage/sessionStore.ts`), so a refresh does not lose your work.

---

## Accuracy

- **Corner detection** (`src/lib/imaging/detectDocument.ts`)
  - Rough candidates come from Otsu segmentation of a morphologically closed image and from edge-region hulls.
  - Each candidate is snapped to the real paper edges. Every side is re-measured at full resolution, fitted with a RANSAC + weighted total-least-squares line, and the corners are taken as line intersections. That gives sub-pixel corners and recovers folded or rounded corners.
  - The paper boundary is the *outermost* strong edge of the expected polarity, so printed frames, table borders and dark headers near the edge don't pull the crop inward.
  - When a nearly as good candidate fully contains the best one, the larger one is chosen. This keeps a white page on a light desk from being cropped to its text block.
  - The detection threshold rejects textured surfaces that contain no page.
- **True page proportions** (`src/lib/imaging/perspective.ts`)
  - The real width/height ratio of the sheet is recovered from its perspective image (Zhang & He, 2007), including the camera focal length when it can be observed. A page shot at an angle therefore no longer comes out squashed.
  - Ratios within 2% of A-series, Letter or Legal snap to the exact paper shape.
- **Warp quality**
  - Inverse homography with bilinear sampling. When the output is smaller than the source region, each pixel averages a grid of samples to keep fine print from aliasing.
  - Crop corners are stored in one reference resolution (`WORKING_MAX_DIMENSION`, `src/lib/imaging/renderPage.ts`) and rescaled whenever the photo is decoded at another size. Print and PDF output is re-rendered from up to 3600 px of the original photo instead of being upscaled.
- **Cleanup** (`src/lib/imaging/enhance.ts`)
  - Shadows and uneven lighting are divided out per RGB channel.
  - Large solid areas (black boxes, dark headers, colour photos) are recognised as printed content and kept, instead of being bleached as "paper in shadow".
  - Black & white uses Sauvola adaptive thresholding with an ink floor, so solid fills stay black.

---

## Keyboard shortcuts

- `Space`: take a photo while the camera is live
- `Ctrl + P` / `Cmd + P`: print the document

---

## Development and testing

```bash
npm install
npm run dev      # Start local dev server
npm test         # Vitest unit tests (detection accuracy, geometry, enhancement, print layout)
npm run build    # Typecheck (tsc --noEmit) and build production bundle
```

`src/lib/imaging/__tests__/sceneFixtures.ts` renders synthetic camera photos with exact ground-truth corners (pinhole projection, anti-aliased edges, noise, shadows, folded corners, printed frames). The detection tests use it to require corner errors below 1 to 1.5 px.
