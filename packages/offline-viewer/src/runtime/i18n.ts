import type { OfflineLocale } from "../format";

const zh = {
  opening: "正在打开…",
  errorTitle: "无法打开文件",
  DATA_CORRUPT: "文件内容不完整或已损坏，请重新导出。",
  UNSUPPORTED_VERSION: "文件格式版本不受支持，请使用新版 EasyDraw 重新导出。",
  UNEXPECTED: "打开文件时出错，请重新导出。",
  noCanvases: "此项目没有画布",
  togglePanel: "画布面板",
  canvasPanel: "画布",
  canvasCount: "{count} 个画布",
  searchCanvases: "搜索画布",
  searchCanvasNames: "搜索画布名称",
  noMatchingCanvas: "没有匹配的画布",
  zoomControl: "画布缩放",
  zoomOut: "缩小",
  zoomIn: "放大",
  zoomReset: "当前缩放 {zoom}%，点击恢复 100%",
  missingImages: "{count} 张图片未找到，请确认与本文件同目录的「{folder}」文件夹完整",
  missingImagesNoFolder: "{count} 张图片未找到",
  fontsFailed: "部分字体未能加载，文字以系统字体显示",
  linkInvalid: "对象链接无效",
  linkOtherProject: "该链接指向其他项目，无法在此文件中打开",
  linkTargetMissing: "链接目标不存在，可能已被删除",
};

const en: typeof zh = {
  opening: "Opening…",
  errorTitle: "Can't open this file",
  DATA_CORRUPT: "The file is incomplete or damaged. Please export it again.",
  UNSUPPORTED_VERSION: "This file format version is not supported. Please export it again with the latest EasyDraw.",
  UNEXPECTED: "Something went wrong while opening the file. Please export it again.",
  noCanvases: "This project has no canvases",
  togglePanel: "Canvas panel",
  canvasPanel: "Canvases",
  canvasCount: "{count} canvases",
  searchCanvases: "Search canvases",
  searchCanvasNames: "Search canvas names",
  noMatchingCanvas: "No matching canvas",
  zoomControl: "Canvas zoom",
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  zoomReset: "Zoom {zoom}%. Click to reset to 100%",
  missingImages: "{count} image(s) not found. Keep the “{folder}” folder next to this file.",
  missingImagesNoFolder: "{count} image(s) not found",
  fontsFailed: "Some fonts could not be loaded; text uses system fonts",
  linkInvalid: "Invalid object link",
  linkOtherProject: "This link points to another project and can't be opened here",
  linkTargetMissing: "The link target no longer exists",
};

export type MessageKey = keyof typeof zh;

export const createTranslator = (locale: OfflineLocale | string) => {
  const table = locale === "en" ? en : zh;
  return (key: MessageKey, values: Record<string, string | number> = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
};
