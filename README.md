# AI Subtitle Translator

## Native MKV workflow

For the local MKV-to-Sinhala workflow that does not call a translation service or require an API key, see [mkv-workflow/README.md](mkv-workflow/README.md). It uses MKVToolNix and Codex-managed translation batches, and preserves the original movie path behind validation gates.

The browser-only SRT page described below remains a separate existing tool and continues to use Gemini.

A simple, browser-based AI subtitle translator that leverages Google Gemini AI models to translate English `.srt` subtitle files into Sinhala.

## Features

- **Direct Browser Execution:** No backend server required. Runs cleanly as a single HTML file.
- **Model Selection:** Toggle between high-accuracy (`Gemini 3.1 Flash Lite Preview`) and low-cost (`Gemini 2.5 Flash Lite`) models dynamically.
- **Batch Processing:** Subtitles are automatically chunked into manageable batches (30, 50, or 80) to maximize Gemini AI translation efficiency and context accuracy.
- **Translation Styles:** Allows opting between "Spoken" (කතාකරන ප්‍රායෝගික සිංහල) and "Formal" (ලිඛිත සිංහල).
- **Beautiful UI:** Polished interface with film grain elements, scanlines, and an interactive status log.
- **Rate-Limit Aware:** Handled gracefully with built-in retries and 6s delays between batches for free Gemini API tiers.

## Usage

1. Obtain a **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/).
2. Open the `index.html` file in any modern web browser.
3. Paste your Gemini API key in the designated input field.
4. Drag & Drop or select your English `.srt` file.
5. Choose your Preferred AI model, translation style, and batch size.
6. Click **TRANSLATE** and monitor the log.
7. Once finished, click **DOWNLOAD SINHALA SRT**.

## Technologies

- HTML5 / CSS3 / Vanilla JavaScript
- Google Generative Language API (Gemini 2.5 & 3.1)
