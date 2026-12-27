// Loads and checks the environment. Imported before the app because ES module
// imports are evaluated first, and the services read process.env on import.
import dotenv from "dotenv-safe";

dotenv.config();
