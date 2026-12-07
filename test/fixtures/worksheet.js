const {
  PDFDocument, rgb, degrees, concatTransformationMatrix, moveTo, lineTo, closePath, stroke, setStrokingColor,
} = require('pdf-lib');

async function worksheetPage(draw, { width = 500, height = 530, rotate = 0, sideways = false } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(sideways ? [height, width] : [width, height]);
  if (rotate) page.setRotation(degrees(rotate));
  if (sideways) page.pushOperators(concatTransformationMatrix(0, 1, -1, 0, height, 0));
  await draw(page);
  return doc.save();
}

async function worksheetPdf({ drawInFigure = false, fourQuadrant = false, ...options } = {}) {
  return worksheetPage((page) => {
    const black = rgb(0, 0, 0);
    const text = (value, x, y, size = 12) => page.drawText(value, { x, y, size });
    const rect = (x, y, width, height, color) => page.drawRectangle({ x, y, width, height, color, borderColor: black, borderWidth: 1 });
    const line = (x, y, x1, y1) => page.drawLine({ start: { x, y }, end: { x: x1, y: y1 }, color: black });
    rect(18, 18, 464, 494); // page frame
    text('Practice worksheet', 40, 481, 18);
    text('(a) Explain the result.', 40, 450);
    rect(40, 382, 420, 53);
    text('(b) Compare the two cases.', 40, 347);
    rect(40, 263, 198, 67);
    page.pushOperators(setStrokingColor(black), moveTo(262, 263), lineTo(460, 263), lineTo(460, 330), lineTo(262, 330), closePath(), stroke());
    text('Case one:', 48, 312);
    text('Case two:', 270, 312);
    text('(c) Sketch the graph.', 40, 220);
    if (fourQuadrant) { // axes crossing in the middle, e.g. for a B-H loop
      line(65, 135, 265, 135);
      line(265, 135, 257, 139); line(265, 135, 257, 131);
      line(165, 75, 165, 195);
      line(165, 195, 161, 187); line(165, 195, 169, 187);
    } else {
      line(65, 75, 265, 75);
      line(265, 75, 257, 79); line(265, 75, 257, 71);
      line(65, 75, 65, 195);
      line(65, 195, 61, 187); line(65, 195, 69, 187);
    }
    if (drawInFigure) line(80, 90, 240, 178);
    rect(300, 75, 120, 55, rgb(0.8, 0.8, 0.8)); // filled decoration
    text('Footer', 40, 42);
  }, options);
}

module.exports = { worksheetPdf, worksheetPage };
