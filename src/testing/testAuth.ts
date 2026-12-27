import { Auth } from "../services/auth";
import { ClientAddresses } from "../services/clientAddress";
import type { Database } from "../services/db";
import { Passkeys } from "../services/passkeys";
import { Sessions } from "../services/sessions";

/** For apps whose tests send the password in the Authorization header. */
export function testAuth(password: string, db: Database): Auth {
  return new Auth(password, new Sessions(db, password), new ClientAddresses(), new Passkeys(db, password));
}
