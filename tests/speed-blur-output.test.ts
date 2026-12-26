import { describe, expect, it } from "vitest";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { fuseSpeedBlur, speedBlurOutputPass } from "../components/cruise/speedBlur";

describe("speed blur fused into the output pass", () => {
  it("keeps tone mapping and colour transfer after the blur taps", () => {
    const src = fuseSpeedBlur(OutputShader.fragmentShader);
    expect(src.indexOf("main_blur(gl_FragColor)")).toBeGreaterThan(-1);
    expect(src.indexOf("0.4")).toBeLessThan(src.indexOf("sRGBTransferOETF( gl_FragColor )"));
    // five taps of the frame, each with its glow, through the one helper (its own declaration aside)
    expect(src.match(/(?<!vec4 )\blit\(/g)).toHaveLength(5);
    expect(src.match(/texture2D\(tDiffuse/g)).toHaveLength(1);
    expect(src.match(/texture2D\(/g)).toHaveLength(2);
  });

  it("exposes an amount uniform that is zero by default", () => {
    const pass = speedBlurOutputPass();
    expect(pass.uniforms.amount.value).toBe(0);
    expect(pass.material.uniforms.amount).toBe(pass.uniforms.amount);
    pass.dispose();
  });

  it("refuses an output shader it cannot patch", () => {
    expect(() => fuseSpeedBlur("void main(){}")).toThrow();
  });
});
