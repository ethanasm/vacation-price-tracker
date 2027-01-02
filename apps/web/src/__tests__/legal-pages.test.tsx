import fs from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import LegalLayout from "../app/(legal)/layout";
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
  OPERATOR_NAME,
  legalContactEmail,
  legalGoverningLaw,
} from "../lib/legal";

jest.mock("../app/(legal)/legal.module.css", () => ({}));

const ENV_KEYS = ["LEGAL_CONTACT_EMAIL", "LEGAL_GOVERNING_LAW", "LEGAL_REPRESENTATIVE"] as const;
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
  it("says whether anyone tracks visitors across sites, and how Do Not Track is treated", () => {
    const { container } = render(<PrivacyPage />);
    expect(screen.getByRole("heading", { name: "Tracking across other sites and apps" })).toBeInTheDocument();
    const text = container.textContent?.replace(/\s+/g, " ");
    for (const words of [
      "We don't follow you across other companies' websites or apps",
      "We also don't let other companies follow you across sites from here",
      "Do Not Track or Global Privacy Control signal",
      "the service works the same with or without one",
    ]) {
      expect(text).toContain(words);
    }
  });

  it("says what the app's update check sends Expo, crash errors included", () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/the next check also sends the\s+error message/)).toBeInTheDocument();
  });

  it("covers added costs, trips priced before tracking and the unfinished form", () => {
    const { container } = render(<PrivacyPage />);
    const text = container.textContent?.replace(/\s+/g, " ");
    for (const words of [
      "any costs you add yourself",
      "You have a day from pricing one to track it. We keep it for a week after that",
      "One that came from a Pinpoints link has 30 minutes from opening the link",
      "It isn't sent to us until you ask for prices.",
    ]) {
      expect(text).toContain(words);
    }
    const deletion = render(<AccountDeletionPage />).container.textContent?.replace(/\s+/g, " ");
    expect(deletion).toContain("costs you added");
    expect(deletion).toContain("A trip you priced but didn't track goes too.");
    expect(deletion).toContain("Date comparisons.");
  });

  it("covers what people in the EU and UK must be told", () => {
    const { container } = render(<PrivacyPage />);
    expect(screen.getByRole("heading", { name: "Why we use it" })).toBeInTheDocument();
    for (const words of [OPERATOR_NAME, "a contract with you", "consent", "legitimate interests", "standard contractual clauses", "stop using your data", "within a month"]) {
      expect(container.textContent?.replace(/\s+/g, " ")).toContain(words);
    }
    expect(screen.getByRole("link", { name: /data protection authority/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Information Commissioner/ })).toBeInTheDocument();
  });

  it("names the EU and UK representative only once there is one", () => {
    const { unmount } = render(<PrivacyPage />);
    expect(screen.queryByText(/our representative/)).not.toBeInTheDocument();
    unmount();
    process.env.LEGAL_REPRESENTATIVE = " Rep Ltd, 1 Test Street, rep@deploy.test ";
    render(<PrivacyPage />);
    expect(screen.getByText(/our representative: Rep Ltd, 1 Test Street, rep@deploy.test\./)).toBeInTheDocument();
  });

  it("names every outside service that receives data", () => {
    render(<PrivacyPage />);
    const services = within(
      screen.getByRole("heading", { name: "Services that receive your data" }).parentElement as HTMLElement,
    );
    for (const name of [/Google \(sign-in\)/, /Groq/, /Langfuse/, /SearchApi \(prices\)/, /Stripe and Link/, /RevenueCat/, /Apple \(payments/, /Resend/, /Expo, Apple and Google/, /Axiom/, /Google Cloud \(hosting\)/, /Cloudflare/, /Logo\.dev \(airline logos\)/]) {
      expect(services.getAllByText(name).length).toBeGreaterThan(0);
    }
  });

  it("says the AI companies get nothing without permission, and how to take it back", () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/Only if you allow it\. We ask before anything is sent to Groq/)).toBeInTheDocument();
    expect(screen.getByText(/Settings, then AI assistant/)).toBeInTheDocument();
  });

  it("says what the chat sends to Groq, without the email address", () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/background the assistant needs: the date\s+your account was created, and a list of your trips/)).toBeInTheDocument();
  });

  it("points at the in-app deletion control", () => {
    render(<PrivacyPage />);
    const links = screen.getAllByRole("link", { name: /how account deletion works/i });
    for (const link of links) expect(link).toHaveAttribute("href", "/account-deletion");
  });
});

describe("terms page", () => {
  it("keeps the rights consumers have where they live", () => {
    render(<TermsPage />);
    expect(screen.getByText(/Nothing in these terms takes away rights you have as a consumer/)).toBeInTheDocument();
    expect(screen.getByText(/can go to court there/)).toBeInTheDocument();
    expect(screen.getByText(/14 days to withdraw, in the EU and the UK/)).toBeInTheDocument();
  });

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
    expect(screen.getByText(/are deleted within about a day/)).toBeInTheDocument();
  });

  it("does not promise that RevenueCat's record goes at once", () => {
    render(<AccountDeletionPage />);
    const [deletedAtOnce, kept] = screen.getAllByRole("list").slice(-2);
    expect(deletedAtOnce).toHaveTextContent("Your subscription record.");
    expect(deletedAtOnce).not.toHaveTextContent("RevenueCat");
    expect(kept).toHaveTextContent("We ask it to delete what it has about you, which is usually done within a day.");
    const { container } = render(<PrivacyPage />);
    expect(container).toHaveTextContent("RevenueCat's record of you usually goes within a day after that.");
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

  it("says when the first payment is taken, with and without a trial", () => {
    render(<SupportPage />);
    expect(screen.getByRole("heading", { name: "How do I subscribe?" })).toBeInTheDocument();
    const when = screen.getByText(/If you get a free trial/);
    expect(when).toHaveTextContent(/With Apple that can be up to 24 hours earlier/);
    expect(when).toHaveTextContent(/Without a trial, you pay for the first month right away/);
  });

  it("says who refunds a payment before the EU and UK withdrawal", () => {
    render(<SupportPage />);
    expect(screen.getByRole("link", { name: "ask Apple" })).toHaveAttribute("href", "https://reportaproblem.apple.com");
    const who = screen.getByText(/Ask whoever took the payment/);
    const withdraw = screen.getByText("Withdraw from contract here");
    expect(who.compareDocumentPosition(withdraw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    // Logo.dev's free plan requires it.
    expect(within(nav).getByRole("link", { name: "Logos provided by Logo.dev" })).toHaveAttribute("href", "https://logo.dev");
  });
});

describe("LegalLayout desktop keyboard scroll", () => {
  it("marks the shell with data-legal-page and unlocks document scrolling in CSS", () => {
    const { container } = render(
      <LegalLayout>
        <SupportPage />
      </LegalLayout>
    );
    expect(container.querySelector("[data-legal-page]")).toBeInTheDocument();

    const css = fs.readFileSync(path.join(__dirname, "../app/(legal)/legal.module.css"), "utf8");
    expect(css).toMatch(/:global\(body:has\(\[data-legal-page\]\)\)[\s\S]*overflow:\s*visible/);
    expect(css).toMatch(/:global\(html:has\(\[data-legal-page\]\)\)[\s\S]*height:\s*auto/);
    // Inner scroll trap removed so PageDown/Space/ArrowDown scroll the window immediately
    // and the site footer follows the document cleanly.
    expect(css).not.toMatch(/overflow-y:\s*auto/);
  });
});
