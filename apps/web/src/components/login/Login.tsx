import { useState } from "react";
import { useAtomValue } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { signIn, signInErrorAtom } from "../../atoms/session.ts";

export function Login() {
  const refusal = useAtomValue(signInErrorAtom);
  const [actor, setActor] = useState("");
  const [token, setToken] = useState("");
  return (
    <main className="login">
      <h1>Appserver watch</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (actor.trim() && token) void signIn(actor, token);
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
    </main>
  );
}
