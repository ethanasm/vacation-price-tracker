import { render, screen, within } from "@testing-library/react";
import AccountDeletionPage from "../app/(legal)/account-deletion/page";
import PrivacyPage from "../app/(legal)/privacy/page";
import SupportPage from "../app/(legal)/support/page";
import TermsPage from "../app/(legal)/terms/page";
import { LegalLinks } from "../components/legal-links";
import { FARE_SETTINGS } from "../components/trip-form/constants";
import {
  LEGAL_CONTACT_PLACEHOLDER,
  LEGAL_GOVERNING_LAW_PLACEHOLDER,
  LEGAL_LAST_UPDATED,
  legalContactEmail,
  legalGoverningLaw,
} from "../lib/legal";

jest.mock("../app/(legal)/legal.module.css", () => ({}));

const ENV_KEYS = ["LEGAL_CONTACT_EMAIL", "LEGAL_GOVERNING_LAW"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("legal env values", () => {
  it("falls back to placeholders, never a real address", () => {
    expect(legalContactEmail()).toBe(LEGAL_CONTACT_PLACEHOLDER);
    expect(LEGAL_CONTACT_PLACEHOLDER).toMatch(/@example\.com$/);
    expect(legalGoverningLaw()).toBe(LEGAL_GOVERNING_LAW_PLACEHOLDER);
  });

  it("treats a blank value as unset", () => {
    process.env.LEGAL_CONTACT_EMAIL = "   ";
    process.env.LEGAL_GOVERNING_LAW = "";
    expect(legalContactEmail()).toBe(LEGAL_CONTACT_PLACEHOLDER);
    expect(legalGoverningLaw()).toBe(LEGAL_GOVERNING_LAW_PLACEHOLDER);
  });

  it("uses the deployment's values when set", () => {
    process.env.LEGAL_CONTACT_EMAIL = " owner@deploy.test ";
    process.env.LEGAL_GOVERNING_LAW = "the State of Testing";
    expect(legalContactEmail()).toBe("owner@deploy.test");
    expect(legalGoverningLaw()).toBe("the State of Testing");
  });
});

describe.each([
  ["privacy", PrivacyPage, "Privacy policy"],
  ["terms", TermsPage, "Terms of service"],
  ["account deletion", AccountDeletionPage, "Delete your account"],
])("%s page", (_name, Page, heading) => {
  it("renders signed out with its heading, date and the configured contact", () => {
    process.env.LEGAL_CONTACT_EMAIL = "owner@deploy.test";
    render(<Page />);

    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.getByText(`Last updated: ${LEGAL_LAST_UPDATED}`)).toBeInTheDocument();
    const contactLinks = screen.getAllByRole("link", { name: "owner@deploy.test" });
    expect(contactLinks.length).toBeGreaterThan(0);
    for (const link of contactLinks) {
      expect(link).toHaveAttribute("href", "mailto:owner@deploy.test");
    }
  });

  it("shows the placeholder contact when none is configured", () => {
    render(<Page />);
    expect(screen.getAllByRole("link", { name: LEGAL_CONTACT_PLACEHOLDER }).length).toBeGreaterThan(0);
  });

  it("uses no em dashes", () => {
    const { container } = render(<Page />);
    expect(container.textContent).not.toMatch(/—/);
  });
});

describe("privacy page", () => {
  it("names every outside service that receives data", () => {
    render(<PrivacyPage />);
    const services = within(
      screen.getByRole("heading", { name: "Services that receive your data" }).parentElement as HTMLElement,
    );
    for (const name of [/Google \(sign-in\)/, /Groq/, /Langfuse/, /SearchApi \(prices\)/, /Stripe and Link/, /RevenueCat/, /Apple \(payments/, /Resend/, /Expo, Apple and Google/, /Axiom/, /Google Cloud \(hosting\)/, /Cloudflare/]) {
      expect(services.getAllByText(name).length).toBeGreaterThan(0);
    }
  });

  it("says what the chat sends to Groq, including the email address", () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/your email\s+address, the date your account was created, and a list of your trips/)).toBeInTheDocument();
  });

  it("points at the in-app deletion control", () => {
    render(<PrivacyPage />);
    const links = screen.getAllByRole("link", { name: /how account deletion works/i });
    for (const link of links) expect(link).toHaveAttribute("href", "/account-deletion");
  });
});

describe("terms page", () => {
  it("states the governing law from the environment", () => {
    process.env.LEGAL_GOVERNING_LAW = "the State of Testing";
    render(<TermsPage />);
    expect(screen.getByText(/governed by the laws of the State of Testing/)).toBeInTheDocument();
  });

  it("falls back to the governing-law placeholder", () => {
    render(<TermsPage />);
    expect(screen.getByText(new RegExp(LEGAL_GOVERNING_LAW_PLACEHOLDER))).toBeInTheDocument();
  });
});

describe("account deletion page", () => {
  it("describes the typed confirmation and what outlives the deletion", () => {
    render(<AccountDeletionPage />);
    expect(screen.getByText("DELETE")).toBeInTheDocument();
    expect(screen.getByText(/Each backup is deleted 30 days after it was made/)).toBeInTheDocument();
    expect(screen.getByText(/are not removed by the in-app deletion/)).toBeInTheDocument();
  });
});

describe("support page", () => {
  it("renders signed out with the configured contact", () => {
    process.env.LEGAL_CONTACT_EMAIL = "owner@deploy.test";
    render(<SupportPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "owner@deploy.test" })).toHaveAttribute(
      "href",
      "mailto:owner@deploy.test",
    );
  });

  it("names the trip form's fare switches as the form does", () => {
    render(<SupportPage />);
    for (const { title } of Object.values(FARE_SETTINGS)) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
  });

  it("points account questions at the deletion and privacy pages", () => {
    render(<SupportPage />);
    expect(screen.getByRole("link", { name: "How account deletion works" })).toHaveAttribute("href", "/account-deletion");
    expect(screen.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy");
  });
});

describe("LegalLinks", () => {
  it("links the public pages", () => {
    render(<LegalLinks className="extra" />);
    const nav = screen.getByRole("navigation", { name: "Help and legal" });
    expect(nav).toHaveClass("extra");
    expect(within(nav).getByRole("link", { name: "Support" })).toHaveAttribute("href", "/support");
    expect(within(nav).getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
    expect(within(nav).getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(within(nav).getByRole("link", { name: "Delete account" })).toHaveAttribute("href", "/account-deletion");
  });
});
