# Bulk Image Renamer

A web-based application to rename multiple image files (JPG, PNG, JPEG) based on a mapping provided in an Excel file and download them as a ZIP file. The application preserves original image quality and provides detailed feedback for files that could not be renamed due to missing mappings.

## Features

- **Excel File Parsing**: Upload an Excel file (`.xlsx` or `.xls`) with two columns: `MÃ SP` (product code) and `MÃ CH` (standardized code).
- **Bulk Image Upload**: Upload multiple image files (JPG, PNG, JPEG) to be renamed.
- **Image Renaming**: Renames image files by mapping their filenames (without extensions) to `MÃ SP` and replacing them with the corresponding `MÃ CH` while keeping the original extension.
- **Quality Preservation**: Ensures no loss of image quality by processing files as raw `ArrayBuffer` data.
- **ZIP Download**: Bundles all images (renamed and skipped) into a single ZIP file (`renamed_images.zip`) for download.
- **Detailed Feedback**: Lists all processed files, highlighting renamed files and specifying skipped files (with their names) if no mapping is found.
- **User-Friendly Interface**: Modern, responsive design with Tailwind CSS, featuring clear status messages, a scrollable file list, and accessible controls.

## Prerequisites

- A modern web browser (e.g., Chrome, Firefox, Edge).
- No server-side setup is required as the application runs entirely in the browser.

## Usage

1. **Prepare Your Excel File**:
   - Create an Excel file (`.xlsx` or `.xls`) with two columns:
     - `MÃ SP`: Product code (e.g., `MFC - MS LUX521 MTQ`).
     - `MÃ CH`: Standardized code (e.g., `30300352200102551095`).
   - Ensure the first row contains the headers `MÃ SP` and `MÃ CH`, followed by rows of data.

2. **Open the Application**:
   - Host the `index.html` file on a web server or open it directly in a browser (e.g., by double-clicking the file or using a local server like `http-server` or `live-server`).

3. **Upload Files**:
   - Click the "Excel File" input to upload your Excel file.
   - Click the "Image Files" input to upload one or more image files (JPG, PNG, JPEG).

4. **Rename and Download**:
   - Click the "Rename and Download ZIP" button (enabled only when both an Excel file and at least one image file are uploaded).
   - The application will:
     - Rename images based on the Excel mapping.
     - List all processed files, showing renamed files and highlighting skipped files (with their names) in red.
     - Generate and download a ZIP file (`renamed_images.zip`) containing all images.

5. **Review Output**:
   - Check the status message for a summary, including the number of renamed files and a list of any skipped files (e.g., `Skipped 2 files (no mapping found): image1.jpg, image2.png`).
   - Extract the ZIP file to verify the renamed images.

## Dependencies

The application uses the following JavaScript libraries, loaded via CDN:
- [xlsx](https://cdnjs.com/libraries/xlsx) (v0.18.5): For parsing Excel files.
- [JSZip](https://cdnjs.com/libraries/jszip) (v3.10.1): For creating ZIP files.
- [FileSaver.js](https://cdnjs.com/libraries/FileSaver.js) (v2.0.5): For triggering file downloads.
- [Tailwind CSS](https://tailwindcss.com): For styling the user interface.

## File Structure

- `index.html`: The main application file containing HTML, JavaScript, and styles.

## Notes

- **Image Quality**: Images are processed as raw `ArrayBuffer` data to preserve their original quality without compression or re-encoding.
- **Skipped Files**: If an image's filename (without extension) does not match any `MÃ SP` in the Excel file, it is included in the ZIP with its original name and listed as skipped in the UI and status message.
- **Performance**: The application handles large numbers of files efficiently, but performance may depend on the browser and system resources.
- **Browser Compatibility**: Tested on modern browsers (Chrome, Firefox, Edge). Ensure JavaScript is enabled.

## Example Excel File Format

```csv
MÃ SP,MÃ CH
MFC - MS LUX521 MTQ,30300352200102551095
MFC - MS LUX522 MTQ,30300352300102552095
ACT01 521 MTQ,30300902205002568095
...
```

## Limitations

- The application assumes the Excel file has a single sheet with `MÃ SP` and `MÃ CH` columns in the first row.
- Filenames are case-sensitive when matching `MÃ SP`. Ensure consistency between image filenames and Excel data.
- Large files or a high number of images may slow down processing, depending on browser performance.

## Troubleshooting

- **Button Disabled**: Ensure both an Excel file and at least one image file are uploaded.
- **No Files Renamed**: Verify that image filenames (without extensions) match the `MÃ SP` column in the Excel file.
- **ZIP File Not Downloading**: Check browser permissions for downloads and ensure JavaScript is enabled.
- **Excel File Not Parsing**: Confirm the Excel file is in `.xlsx` or `.xls` format and follows the expected structure.

## License

This project is provided as-is for personal or commercial use. The included libraries (`xlsx`, `JSZip`, `FileSaver.js`, `Tailwind CSS`) are subject to their respective licenses.