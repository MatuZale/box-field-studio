# Box Field Studio

Turn a photo or video into a grid of numbered shapes. Compare fixed and merging cells on the same frame, change their shape and colours, and save the result. [Open Box Field Studio](https://matuzale.github.io/box-field-studio/)

![The Clifford attractor rendered as numbered hexagons, with Baltic Dusk and Coral Radio in the colour tape bank](docs/studio-preview.webp)

## Try it with your own image

1. Choose **Open file** or drag a photo onto the preview. JPEG and PNG are good starting points. You can also open a video your browser can play, or use the included Clifford attractor and ASCII shark clips.
2. Select **Fixed cells** or **Merged cells** and choose a square, circle, diamond or hexagon. Adjust **Grid spacing** to change the amount of detail and **Layer opacity** to blend the filter with the source.
3. Pick a tape from the bank. **Auto** uses each filter’s default colours, **Reference** maps brightness to the reference palette, and **Source RGB** samples colours from your file. **Matuzale** starts with five colours. **Custom** opens your current draft.
4. Select a swatch to edit it with the colour picker or type a hex value, such as `#F4B72E`. Add or remove colours to build a tape with **1 to 12 swatches**, or reverse their order.
5. Choose **Compare** and use the split slider to compare the two filters or the source against the selected filter. **Save PNG** saves the current view, including the divider position in a comparison. For video, pause on the frame you want.

On the public site, your browser reads the selected file on your device. Imported photos and videos are never uploaded. Use the **EN** and **PL** channel keys to change languages. With either key focused, press **1** for English or **2** for Polish. The miniature cassette beside the keys switches between the dark **Tape** and light **Paper** themes.

## Save and reuse colour tapes

Enter a **Tape name** and choose **Save tape**. Each stripe on the named cassette shows one swatch, in order from shadows to highlights. Save more tapes the same way, then select a cassette to apply its colours to another photo or video.

Editing a swatch on **Matuzale** or a saved tape copies its colours into **Custom**. Save the edited draft under a new name to keep both versions. You can also select a saved tape and choose **Save a copy** to duplicate it.

To rename a saved tape, select it, change **Tape name** and choose **Rename**. To remove it, select **Delete** and confirm with **Delete tape**.

Your draft and named tapes are stored on this device in the browser and site where you created them. The public site and a locally running Studio have separate tape banks.

## How the filters work

Both filters sample the source on a regular square grid. Each cell carries a brightness value from **00** to **99**. The selected shape defines its outline. Its size also reflects coverage, so fading or transparent parts of the input leave space between shapes.

| Filter | What happens on the grid |
| --- | --- |
| **Fixed cells** | Each sample draws one shape inside its own cell. Neighbouring cells stay separate even on a flat patch of colour. The default palette takes each cell’s colour from the source. |
| **Merged cells** | Four neighbouring cells with enough coverage and similar brightness can form a **2 × 2** group. Four such regions can form a **4 × 4** group. A group draws one larger shape. Fine edges retain smaller cells. The default palette maps brightness to a colour from the reference palette. |

On video, a small tolerance for existing groups and a short transition smooth the change between grouped and separate cells. Both filters use the same tape editor. A single swatch gives the shapes one colour. With two or more, consecutive swatches form a gradient from shadows to highlights. Very dark or nearly transparent samples fade toward the background even when the first custom swatch is bright.

## Run locally

The public site is a static application built with HTML, CSS, JavaScript and Canvas. It previews browser-readable media and exports PNGs at the preview resolution, up to 1280 pixels on the long edge. To serve it yourself, publish the repository root with its directory structure intact. There is no build step.

For whole-video export or additional input formats on macOS or Linux, put **Python 3**, **Node.js** (20 or newer recommended), **FFmpeg** and **ffprobe** on your PATH. Use FFmpeg and ffprobe builds with the `fd` input protocol, such as FFmpeg 7.1. Start the helper from the repository root.

```sh
python3 studio_server.py
```

On macOS you can also open **Studio.command** in Finder. The local helper opens Studio on the loopback interface. Choose a video and select **Save video** to render the selected filter, shape, tape and opacity as an H.264 MP4, with the first audio track encoded as AAC when present. Local video export supports up to 1920 pixels on the long edge and 60 fps. The comparison view is available as a PNG.

## Credits

Created by **Tomasz Młynik / Matuzale**. [Portfolio](https://matuzale.github.io/matuzale/)

The interface uses Space Grotesk by the Space Grotesk Project Authors and IBM Plex Mono by IBM. The rasterised tile numerals use Sora Sagano’s Aileron Regular as distributed with Pillow. Space Grotesk and IBM Plex Mono are distributed under the SIL Open Font License 1.1. [Bundled font notices](assets/fonts/font-licenses.txt)
