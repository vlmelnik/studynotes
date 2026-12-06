// The recognition worker of the web build (built as a classic script to
// dist-web/tesseract/ocr-worker.js). It checks every model file it fetches
// against the shipped SHA-256 before tesseract.js' own worker script, loaded
// next, can use it: the bytes Tesseract reads are the bytes that were checked.

import ocrPoolMod from '../shared/ocr-pool.js';
import { verifyingFetch } from './ocr-model-fetch.js';

const { OCR_MODELS } = ocrPoolMod;

self.fetch = verifyingFetch(self.fetch.bind(self), OCR_MODELS);
self.importScripts('worker.min.js');
