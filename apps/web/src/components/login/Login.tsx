import { useState } from "react";
import { useAtomValue } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { createDialogController, Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { currentSessionId } from "../../atoms/client.ts";
import { signIn, signInErrorAtom } from "../../atoms/session.ts";

export const signInDialog = createDialogController();

export function asAdmin(run: () => void) {
  if (currentSessionId()) run();
  else void signInDialog.open();
}

export function SignIn() {
  return (
    <Dialog controller={signInDialog}>
      <DialogBackdrop />
      <DialogContent className="login">
        <DialogTitle>Sign in to change things</DialogTitle>
        <SignInForm />
      </DialogContent>
    </Dialog>
  );
}

function SignInForm() {
  const refusal = useAtomValue(signInErrorAtom);
  const [actor, setActor] = useState("");
  const [token, setToken] = useState("");
  return (
    <>
      <p className="muted">Anyone can watch the fleet. Restarts, simulations and logs need the admin token.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!actor.trim() || !token) return;
          void signIn(actor, token).then(() => {
            if (currentSessionId()) void signInDialog.close();
          });
        }}
      >
        <Field>
          <FieldLabel>Your name</FieldLabel>
          <Input value={actor} onValueChange={setActor} autoComplete="name" maxLength={40} required />
        </Field>
        <Field>
          <FieldLabel>Admin token</FieldLabel>
          <Input type="password" value={token} onValueChange={setToken} required />
        </Field>
        <Button type="submit" data-variant="solid">
          Sign in
        </Button>
        {refusal && (
          <p className="err" role="alert">
            {refusal}
          </p>
        )}
      </form>
      <p className="muted">Every action is logged under your name.</p>
    </>
  );
}
