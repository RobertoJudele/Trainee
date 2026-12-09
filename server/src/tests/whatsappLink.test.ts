import { describe, it, expect } from "@jest/globals";
import { whatsAppChatUrl } from "../utils/whatsapp";

// Trainers save WhatsApp as a bare number or as a wa.me / api.whatsapp.com
// link (validation accepts all three), so the public page has to turn any of
// them into a chat link. A bare number used to fail safeUrl and hide the button.
describe("whatsAppChatUrl", () => {
  it("builds a wa.me link from a bare international number", () => {
    expect(whatsAppChatUrl("+40 721 234 567")).toBe("https://wa.me/40721234567");
  });

  it("reads the number out of a wa.me link", () => {
    expect(whatsAppChatUrl("https://wa.me/40721234567")).toBe("https://wa.me/40721234567");
  });

  it("reads the number out of an api.whatsapp.com link", () => {
    expect(whatsAppChatUrl("api.whatsapp.com/send?phone=40721234567")).toBe(
      "https://wa.me/40721234567"
    );
  });

  it("pre-fills the message", () => {
    expect(whatsAppChatUrl("+40721234567", "Bună, Andrei!")).toBe(
      "https://wa.me/40721234567?text=Bun%C4%83%2C%20Andrei!"
    );
  });

  it("returns null when there is no usable number", () => {
    expect(whatsAppChatUrl("instagram.com/andrei")).toBeNull();
    expect(whatsAppChatUrl("javascript:alert(1)")).toBeNull();
    expect(whatsAppChatUrl("")).toBeNull();
    expect(whatsAppChatUrl(null)).toBeNull();
  });
});
