import { describe, expect, it } from "vitest";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { fuseSpeedBlur, speedBlurOutputPass } from "../components/cruise/speedBlur";

describe("speed blur fused into the output pass", () => {
  it("keeps tone mapping and colour transfer after the blur taps", () => {
    const src = fuseSpeedBlur(OutputShader.fragmentShader);
    expect(src.indexOf("main_blur(gl_FragColor)")).toBeGreaterThan(-1);
    expect(src.indexOf("0.4")).toBeLessThan(src.indexOf("sRGBTransferOETF( gl_FragColor )"));
    // five radial taps and the velocity blur's one, each with its glow, through the one helper (its own declaration aside)
    expect(src.match(/(?<!vec4 )\blit\(/g)).toHaveLength(6);
    expect(src.match(/texture2D\(tDiffuse/g)).toHaveLength(1);
    // besides the frame: the glow, then depth and quarter-size texels for the scattering and the mist
    expect(src.match(/texture2D\(tBloom/g)).toHaveLength(1);
    expect(src.match(/texture2D\(tDepth/g)).toHaveLength(2);
    expect(src.match(/texture2D\(tScatter/g)).toHaveLength(2);
    expect(src.match(/texture2D\(tMist/g)).toHaveLength(1);
    // and for the velocity blur, the neighbourhood's fastest movement and the velocity at two places
    expect(src.match(/texture2D\(/g)).toHaveLength(10);
    expect(src.indexOf("color.rgb = misted(color.rgb)")).toBeGreaterThan(-1);
    expect(src.indexOf("color.rgb = misted(color.rgb)")).toBeLessThan(src.indexOf("color.rgb += scattered()"));
    expect(src.indexOf("color.rgb += scattered()")).toBeLessThan(src.indexOf("sRGBTransferOETF( gl_FragColor )"));
  });

  it("exposes an amount uniform that is zero by default", () => {
    const pass = speedBlurOutputPass();
    expect(pass.uniforms.amount.value).toBe(0);
    expect(pass.material.uniforms.amount).toBe(pass.uniforms.amount);
    pass.dispose();
  });

  it("reads the scene and scattering depths at high precision", () => {
    expect(fuseSpeedBlur(OutputShader.fragmentShader)).toContain("uniform highp sampler2D tScatter, tDepth;");
  });

  it("refuses an output shader it cannot patch", () => {
    expect(() => fuseSpeedBlur("void main(){}")).toThrow();
  });
});

it("runs each selected operator once before grading and display transfer", () => {
  const shader = fuseSpeedBlur(OutputShader.fragmentShader);
  for (const operator of ["NeutralToneMapping", "ACESFilmicToneMapping"]) {
    expect(shader.split(operator)).toHaveLength(2);
    expect(shader.indexOf(operator)).toBeLessThan(shader.indexOf("applyGrade(gl_FragColor.rgb)"));
  }
  expect(shader.split("applyGrade(gl_FragColor.rgb)")).toHaveLength(2);
  expect(shader.indexOf("applyGrade(gl_FragColor.rgb)")).toBeLessThan(shader.indexOf("sRGBTransferOETF"));
});
