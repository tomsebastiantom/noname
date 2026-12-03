/**
 * Commerce UI money conversions — now the shared rule (VER-07).
 *
 * The client's conversion is the *tolerant* one: catalogue prices are text that may not be representable, so an unrepresentable value is `null`, not a crash.
 * The strict entry (`toMinorUnits`) lives in `@noname/shared` beside this one, for code that must fail loudly instead.
 */
export { currencyExponent, fromMinorUnits, tryToMinorUnits as toMinorUnits } from "@noname/shared";
