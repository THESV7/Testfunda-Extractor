# TestFunda AI Mock Analyzer

A powerful Chrome Extension designed to extract, analyze, and format complex mock exam data from the TestFunda platform into comprehensive, actionable performance reports. 

Powered by Vanilla JavaScript and the Google Gemini AI API, this tool intelligently parses unstructured exam content, automatically categorizes questions by topic, and provides custom analytics to help optimize your study strategy.

## 🚀 Features

* **Intelligent Data Extraction:** Scrapes complex DOM structures (including AngularJS rendered content) to extract question text, options, and solutions while preserving images and formatting.
* **AI-Powered Topic Classification:** Integrates with the Google Gemini API to automatically classify each question into specific topics. Features a robust multi-model fallback queue to handle API rate limits (HTTP 429) gracefully without manual intervention.
* **Custom Analytics (Power Accuracy):** Calculates a priority score based on "Known Right" (KR), "Known Wrong" (KW), "Not Known Right" (NR), "Not Known Wrong" (NW), and time spent per question to rank topics and highlight exactly what you need to study next.
* **Smart UI Formatting:** Automatically formats long solutions into a clean two-column layout using a dynamic line-count and image-height splitting algorithm.
* **Standalone Reports:** Generates a beautiful, single-file HTML report that can easily be saved as a PDF for offline review.

## 🛠️ Tech Stack

* **Frontend:** Vanilla JavaScript, HTML5, CSS3
* **Platform:** Google Chrome Extension API
* **AI Integration:** Google Gemini AI API

## ⚙️ Installation

1. Clone or download this repository to your local machine.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** using the toggle switch in the top right corner.
4. Click the **Load unpacked** button in the top left.
5. Select the `Testfunda-Extractor` folder from the downloaded repository.
6. The extension is now installed and will appear in your Chrome toolbar.

## 🔑 Usage

1. Obtain a free [Google Gemini API Key](https://aistudio.google.com/).
2. Navigate to your mock exam review page on the TestFunda platform.
3. Click the extension icon in your Chrome toolbar.
4. (First time) Enter your Gemini API key in the configuration settings.
5. Click **Extract Exam Data**.
6. The extension will parse the page, communicate with the Gemini API to categorize the questions, and open a new tab with your formatted HTML report.
7. Print the page (Ctrl+P / Cmd+P) to save it as a highly readable PDF.

## 🧠 Why I Built This

Reviewing mock exams natively on the platform was inefficient due to a clunky interface that mixed passages and sub-questions poorly. It also lacked the ability to aggregate performance data effectively to identify weak topics. This extension turns a tedious 2-hour manual review process into a 1-click operation, providing a personalized study guide.
