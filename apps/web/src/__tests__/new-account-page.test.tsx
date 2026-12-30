import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import NewAccountPage from "../app/new-account/page";
import { redirectTo } from "../lib/navigation";

jest.mock("../lib/navigation", () => ({ redirectTo: jest.fn() }));

const API = "https://localhost:8000/v1/auth";
const answer = (status: number, body?: unknown) =>
  ({ ok: status < 400, status, json: async () => body ?? {} }) as Response;
const mockFetch = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockFetch.mockReset();
  globalThis.fetch = mockFetch;
});

async function open(info: unknown) {
  mockFetch.mockResolvedValueOnce(answer(200, info));
  render(<NewAccountPage />);
  await screen.findByRole("heading", { name: "Create a new account?" });
}

it("sends someone who already has an account back to sign in", async () => {
  await open({ provider: "apple", email: null });
  expect(screen.getByText(/No account uses this Apple sign-in yet.*the way you did the first time/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/");
});

it("creates the account", async () => {
  await open({ provider: "google", email: "me@example.com" });
  expect(screen.getByRole("link", { name: "terms" })).toHaveAttribute("href", "/terms");
  expect(screen.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy");
  expect(screen.getByText("me@example.com")).toBeInTheDocument();
  mockFetch.mockResolvedValueOnce(answer(204));
  await userEvent.click(screen.getByRole("button", { name: "Create a new account" }));
  await waitFor(() => expect(redirectTo).toHaveBeenCalledWith("/trips"));
  expect(mockFetch).toHaveBeenLastCalledWith(`${API}/new-account`, expect.objectContaining({ method: "POST" }));
});

it.each([
  ["signups_full", "full"],
  ["not_approved", "approval"],
  ["access_denied", "denied"],
  ["sign_in_in_use", "in-use"],
])("a refusal for %s goes to the page that explains it", async (detail, reason) => {
  await open({ provider: "apple", email: null });
  mockFetch.mockResolvedValueOnce(answer(403, { detail }));
  await userEvent.click(screen.getByRole("button", { name: "Create a new account" }));
  await waitFor(() => expect(redirectTo).toHaveBeenCalledWith(`/access-denied?reason=${reason}`));
});

it("can be tried again after a failure, and starts over once it is too old", async () => {
  await open({ provider: "apple", email: null });
  mockFetch.mockResolvedValueOnce(answer(403, { detail: "CSRF token missing or invalid." }));
  await userEvent.click(screen.getByRole("button", { name: "Create a new account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("wasn't created");
  expect(redirectTo).not.toHaveBeenCalled();
  mockFetch.mockResolvedValueOnce(answer(500));
  await userEvent.click(screen.getByRole("button", { name: "Create a new account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("wasn't created");
  mockFetch.mockResolvedValueOnce(answer(401));
  await userEvent.click(screen.getByRole("button", { name: "Create a new account" }));
  expect(await screen.findByRole("heading", { name: "Sign in again" })).toBeInTheDocument();
});

it("starts over without a sign-in to ask about", async () => {
  mockFetch.mockResolvedValueOnce(answer(404));
  render(<NewAccountPage />);
  expect(await screen.findByRole("heading", { name: "Sign in again" })).toBeInTheDocument();
});

it("doesn't call a server problem a timeout", async () => {
  mockFetch.mockResolvedValueOnce(answer(500));
  render(<NewAccountPage />);
  expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "This page didn't load" })).toBeInTheDocument();
});
