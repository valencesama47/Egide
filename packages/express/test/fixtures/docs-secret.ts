import { secret } from "@egide-js/core";
import { z } from "zod";

export const login = z.strictObject({
  email: z.email(),
  password: secret(z.string().min(12)),
});
// In the handler: input.body.password.reveal()
