subjects.forEach((s) => {
    const margin = 4;
    const x = s.x - margin;
    const y = s.y - margin;
    const wBox = s.w + margin * 2;
    const hBox = s.h + margin * 2;

    // Outer box
    ctx.strokeStyle = "rgba(79,209,197,0.95)";
    ctx.shadowColor = "rgba(79,209,197,0.5)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.rect(x, y, wBox, hBox);
    ctx.stroke();

    ctx.shadowBlur = 0;
=======
  subjects.forEach((s) => {
    const margin = 4;
    const x = s.x - margin;
    const y = s.y - margin;
    const wBox = s.w + margin * 2;
    const hBox = s.h + margin * 2;

    // Outer box
    ctx.strokeStyle = "rgba(79,209,197,0.95)";
    ctx.shadowColor = "rgba(79,209,197,0.5)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.rect(x, y, wBox, hBox);
    ctx.stroke();

    ctx.shadowBlur = 0;

    // Eye markers (if we have an approximate face)
    if (
      typeof s.leftEyeX === "number" &&
      typeof s.leftEyeY === "number" &&
      typeof s.rightEyeX === "number" &&
      typeof s.rightEyeY === "number"
    ) {
      ctx.save();
      ctx.fillStyle = "#4fd1c5";
      const r = 3;

      ctx.beginPath();
      ctx.arc(s.leftEyeX, s.leftEyeY, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(s.rightEyeX, s.rightEyeY, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
>>>>>>> REPLACE