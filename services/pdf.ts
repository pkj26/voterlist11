
// Simple PDF Service
// Relies on global window.pdfjsLib

export const loadPdfDocument = async (file: File) => {
  const arrayBuffer = await file.arrayBuffer();
  // @ts-ignore
  return window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
};

/**
 * renderPageToImage
 * @param pdfDoc Loaded PDF document
 * @param pageNumber Page to render
 * @param scale Higher scale means better accuracy for OCR. Default 4.0 for Ultra HD.
 */
export const renderPageToImage = async (pdfDoc: any, pageNumber: number, scale: number = 5.0) => {
  const page = await pdfDoc.getPage(pageNumber);
  
  const viewport = page.getViewport({ scale: scale });
  
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  
  if (!context) throw new Error("Canvas Error");

  canvas.height = viewport.height;
  canvas.width = viewport.width;

  const renderContext = {
    canvasContext: context,
    viewport: viewport,
  };

  await page.render(renderContext).promise;

  // Return base64 string (no header)
  // Using PNG for lossless quality to maximize OCR accuracy
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.split(',')[1];
};
