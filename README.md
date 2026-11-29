# Box Field Studio

Turn a photo or video into a grid of numbered boxes. Compare two filters on the same frame and save the result. [Open Box Field Studio](https://matuzale.github.io/box-field-studio/)

![Box Field Studio with the Merged cells filter and the five-colour Matuzale tape applied to a Clifford attractor](docs/studio-preview.webp)

## Try it with your own image

1. Choose **Open file** or drag a photo onto the preview. JPEG and PNG are good starting points. You can also open a video your browser can play, or use the included Clifford attractor and ASCII shark clips.
2. Select **Fixed cells** or **Merged cells**. Adjust **Grid spacing** to change the amount of detail and **Layer opacity** to blend the filter with the source.
3. Under **Colour tape**, choose **Source RGB**, the reference palette or **Matuzale tape**. Edit any of the five swatches to make your own tape, or reverse their order. The swatches run from shadows to highlights.
4. Choose **Compare** and use the split slider to compare the two filters or the source against the selected filter. **Save PNG** saves the current view, including the divider position in a comparison. For video, pause on the frame you want.

On the public site, your browser reads the selected file on your device. Imported photos and videos are never uploaded. Use **EN** or **PL** to switch languages. Your language and custom tape are saved in this browser.

## How the filters work

Both filters sample the source on a regular grid. Each box carries a brightness value from **00** to **99**. Its size also reflects coverage, so fading or transparent parts of the input leave space between boxes.

| Filter | What happens on the grid |
| --- | --- |
| **Fixed cells** | Each sample draws one box inside its own cell. Neighbouring cells stay separate even on a flat patch of colour. The default palette takes each box’s colour from the source. |
| **Merged cells** | Four neighbouring cells with enough coverage and similar brightness can form a **2 × 2** box. Four such regions can form a **4 × 4** box. Fine edges retain smaller boxes. The default palette maps brightness to a colour from the reference palette. |

On video, a small tolerance for existing groups and a short transition smooth the change between grouped and separate cells. Both filters accept the same five-colour tape. With a custom tape, very dark or nearly transparent samples fade toward the background even when the first swatch is bright.

## Run locally

The public site is a static application built with HTML, CSS, JavaScript and Canvas. It previews browser-readable media and exports PNGs at the preview resolution, up to 1280 pixels on the long edge. To serve it yourself, publish the repository root with its directory structure intact. There is no build step.

For whole-video export or additional input formats on macOS or Linux, put **Python 3**, **Node.js** (20 or newer recommended), **FFmpeg** and **ffprobe** on your PATH. Use FFmpeg and ffprobe builds with the `fd` input protocol, such as FFmpeg 7.1. Start the helper from the repository root.

```sh
python3 studio_server.py
```

On macOS you can also open **Studio.command** in Finder. The local helper opens Studio on the loopback interface. Choose a video and select **Save video** to render the selected filter and opacity as an H.264 MP4, with the first audio track encoded as AAC when present. Local video export supports up to 1920 pixels on the long edge and 60 fps. The comparison view is available as a PNG.

## Credits

Created by **Tomasz Młynik / Matuzale**. [Portfolio](https://matuzale.github.io/matuzale/)

The interface uses Space Grotesk by the Space Grotesk Project Authors and IBM Plex Mono by IBM. The rasterised tile numerals use Sora Sagano’s Aileron Regular as distributed with Pillow. Space Grotesk and IBM Plex Mono are distributed under the SIL Open Font License 1.1. [Bundled font notices](assets/fonts/font-licenses.txt)
