# Box Field Studio

Turn a photo or video into a grid of shapes with optional numbers. Compare fixed and merging cells on the same frame, change their shape and colours, and save the result. [Open Box Field Studio](https://matuzale.github.io/box-field-studio/)

![The same Clifford frame in Baltic Dusk on the left and Coral Radio on the right, with the IN/OUT loop and tape selectors visible](docs/studio-preview.webp)

## Try it with your own image

1. Choose **Open file** or drag a photo onto the preview. JPEG and PNG are good starting points. You can also open a video your browser can play, or use the included Clifford attractor and ASCII shark clips.
2. Select **Fixed cells** or **Merged cells** and choose a square, circle, diamond or hexagon. Adjust **Grid spacing** to change the amount of detail and **Layer opacity** to blend the filter with the source.
3. Pick a tape from the bank. **Auto** uses each filter’s default colours, **Reference** maps brightness to the reference palette, and **Source RGB** samples colours from your file. **Matuzale** starts with five colours. **Custom** opens your current draft.
4. Select a swatch to edit it with the colour picker or type a hex value, such as `#F4B72E`. Add or remove colours to build a tape with **1 to 12 swatches**, or reverse their order.
5. Choose **Compare** to see two colour tapes, the two filters, or the source and selected filter side by side. Drag the divider directly on the preview or use **Split position**. **Save PNG** saves the current view, including its split position. For video, pause on the frame you want.

On the public site, your browser reads the selected file on your device. Imported photos and videos are never uploaded. Use the **EN** and **PL** channel keys to change languages. With either key focused, press **1** for English or **2** for Polish. The miniature cassette beside the keys switches between the dark **Tape** and light **Paper** themes.

## Filter only a subject

1. Pick **Filter area → Subject only**. For video, pause on a frame where the subject has a clear outline.
2. Click **Select subject** and draw a close rectangle around the object. With a keyboard, use the arrows to move the rectangle, Shift + arrows to resize it, and Enter to confirm.
3. Studio tracks the object from that frame toward both ends of the clip. When tracking finishes, you can scrub, loop a range or reselect the subject from a clearer frame. On a frame where tracking loses the subject, Studio leaves the source visible with **Keep** or shows an empty frame with **Hide**.
4. Set **Background → Keep** for the original background around the filtered shape, or **Hide** for a cutout. PNG preserves transparency outside the cutout. Video fills that area with a near-black background. **Compare → Source / Selected filter** leaves the source on the left and applies the selected treatment on the right.

Tracking runs on the device. It works best when the subject has a visible outline and differs from its surroundings. A shot cut, long occlusion or similar object can break the track. Use **Change selection** to retry from a clearer frame.

## Grade a shot

Open **Colour lab** at the top of the settings pane. Start with **Source RGB** to see how the colours in your file respond. **Exposure** adjusts brightness in stops, **Contrast** shapes the shadows and highlights together, and **Saturation** runs from greyscale at 0% to double strength at 200%. Under **Channel contrast**, adjust red, green and blue separately. The curves show what each channel does to a ramp from black to white.

The filter samples the adjusted colours before it assigns numbers, merges cells or maps them to a tape. With a custom tape, its swatches stay the colours you chose. The adjustments change where those colours appear. **Source** shows the original. Toggle **Apply grading** to compare the result on a paused frame or an IN/OUT loop. Saving a tape captures all six sliders and remembers whether grading was enabled. Factory tapes, **Custom** and older tapes saved without grading use the working settings in your browser.

The same controls apply to **Save PNG** and **Save video**, including a marked clip. For WebM, Studio requests VP9 first to preserve the tonal range in desktop video editors. It can also use VP8 on browsers that need it. [Open the Colour lab on the demo](https://matuzale.github.io/box-field-studio/#gradePanel)

## Loop a shot and compare tapes

[Open the tape comparison on the Clifford demo](https://matuzale.github.io/box-field-studio/?compare=tapes)

1. Open a video. Move the playhead to the beginning of a shot and choose **Set IN**. Move to the first instant after the shot and choose **Set OUT**. You can also drag either handle under the playhead, or focus a handle and use the arrow keys to adjust it in hundredths of a second.
2. Press **Loop**, choose **Compare**, then select **Two colour tapes**. Pick a **Left tape** and a **Right tape** from the presets, your custom draft or your saved tapes. Drag the divider across the shot as it repeats. Both sides use the same frame, filter, shape, grid and opacity. The markers stay in place when you change a tape or move the divider.
3. **Save PNG** captures the split frame. To export the clip with one of the compared tapes, select it on the main shelf and choose **Save video**. The export window names the shelf tape and shows the range. **Reset** restores full-length export. Opening another file starts a fresh range.

For cuts shorter than a tenth of a second, use the local FFmpeg edition when exact timing or a brief sound matters. Browser encoders can add several frames of padding to such a short recording.

## Save and reuse colour tapes

To compare two grades of one palette, choose **Matuzale** or **Custom**, set **Contrast** to −30% and save the tape as **Soft**. With **Soft** selected, raise **Contrast** to +45%. Studio puts the edit in **Custom**. Save it as **Punch**, then pick **Soft** on the left and **Punch** on the right in **Compare → Two colour tapes**. Both sides play the same IN/OUT loop, each with its saved grade. Choose **Custom** on one side to audition further edits before saving.

Each cassette gets a printed VHS-style cover and a stripe for every swatch from shadows to highlights. Editing a swatch on **Matuzale** or a saved tape copies its colours into **Custom**. **Save a copy** duplicates the swatches and grading of a selected tape. Switch between **Tape** and **Paper** to see the dark and light covers.

To rename a saved tape, select it, change **Tape name** and choose **Rename**. To remove it, select **Delete** and confirm with **Delete tape**.

Your draft and named tapes are stored on this device in the browser and site where you created them. The public site and a locally running Studio have separate tape banks.

## How the filters work

Both filters sample the source on a regular square grid. Each cell carries a brightness value from **00** to **99**. The selected shape defines its outline. Its size also reflects coverage, so fading or transparent parts of the input leave space between shapes.

Under **Cell numbers**, choose **Always** for numbers in every visible cell, **Off** for shapes alone or **Hybrid** for the original size-dependent lettering. Always scales the digits to fit small shapes. A larger **Grid spacing** makes the values easier to read. The choice applies to both tapes, your PNG and the exported video.

| Filter | What happens on the grid |
| --- | --- |
| **Fixed cells** | Each sample draws one shape inside its own cell. Neighbouring cells stay separate even on a flat patch of colour. The default palette takes each cell’s colour from the source. |
| **Merged cells** | Four neighbouring cells with enough coverage and similar brightness can form a **2 × 2** group. Four such regions can form a **4 × 4** group. A group draws one larger shape. Fine edges retain smaller cells. The default palette maps brightness to a colour from the reference palette. |

On video, a small tolerance for existing groups and a short transition smooth the change between grouped and separate cells. Both filters use the same tape editor. A single swatch gives the shapes one colour. With two or more, consecutive swatches form a gradient from shadows to highlights. Very dark or nearly transparent samples fade toward the background even when the first custom swatch is bright.

With **Merged cells**, the **Source RGB** tape also tests colour differences. Two areas with similar brightness but different hues can stay separate on its side of a tape comparison. Each side shows the result that tape produces on its own.

If a dark background picks up tiny coloured cells, open **Background cleanup** beneath **Layer opacity**. Both filters start at **50%**. Raise the strength for a noisy photo or clip, or lower it to recover faint detail. At **0%** this cleanup is off. Studio remembers the strength in this browser and uses it for both sides of a filter comparison, PNGs and video exports.

## Supported media and export

Open **Supported formats** below the preview to see what you can import and which export formats are available on your device. After an import, a status light above the image confirms the file name. If the file cannot be opened, Studio shows a reason and keeps the previous shot and its IN/OUT points.

| Media | On the public site | With the local helper |
| --- | --- | --- |
| Photo input | JPEG, PNG, WebP, GIF and AVIF, depending on the browser | Additional formats supported by your FFmpeg build, including TIFF |
| Video input | MP4, MOV and WebM when the browser can decode the tracks inside the file | Additional containers and codecs, including MKV and AVI |
| Still export | PNG of the visible preview, up to 1280 px on the long edge. Comparison exports include the split. | Same |
| Video export | MP4 or WebM when the browser has a matching recorder. The browser chooses the codecs. | MP4 and QuickTime MOV with H.264/AAC, or WebM with VP9/Opus, depending on the installed encoders |

To export, choose **Save video**, check the time range, select **File format** and **Resolution**, then choose **Export video**. The default range covers the whole clip. The film uses the selected filter, shape, colours and opacity, with source audio when available. The menu shows the actual output dimensions in the orientation of your clip. For a 1920 × 1080 source you can choose 1920 × 1080, 1280 × 720, 960 × 540 or 854 × 480. A portrait clip gets portrait dimensions. Smaller sources keep their size.

During export, the orb’s glow moves through the active tape’s swatches in shelf order, fading from the last colour back to the first. Each transition takes 1.7 seconds. A single-colour tape keeps its hue. A highlight sweeps across **Exporting…** in English or **Eksportowanie…** in Polish. With reduced motion, the indicator stays still in the tape’s first colour.

On the public site, keep Studio visible until the download begins. Recording takes about as long as the selection and targets up to 30 fps, depending on the device and source. The browser can add a few frames of padding. You can cancel from the export window. For frame-by-frame rendering, the local helper supports up to 60 fps. Both editions support video up to 1920 px on the long edge.

## Run locally

The public edition is a static HTML, CSS, JavaScript and Canvas application. To serve it yourself, publish the repository root with its directory structure intact. There is no build step.

For the local FFmpeg edition on macOS or Linux, put **Python 3**, **Node.js** (20 or newer recommended), **FFmpeg** and **ffprobe** on your PATH. Use FFmpeg and ffprobe builds with the `fd` input protocol, such as FFmpeg 7.1. Start the helper from the repository root.

```sh
python3 studio_server.py
```

On macOS you can also open **Studio.command** in Finder. The helper opens Studio on the loopback interface. Imported files are processed on that computer. The helper accepts files up to 512 MiB and clips up to 15 minutes. The export window tells you whether FFmpeg or the browser will render the selected format.

## Credits

Created by **Tomasz Młynik / Matuzale**. [Portfolio](https://matuzale.github.io/matuzale/)

The interface uses Space Grotesk by the Space Grotesk Project Authors and IBM Plex Mono by IBM. The rasterised tile numerals use Sora Sagano’s Aileron Regular as distributed with Pillow. Space Grotesk and IBM Plex Mono are distributed under the SIL Open Font License 1.1. [Bundled font notices](assets/fonts/font-licenses.txt)
