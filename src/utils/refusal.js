/** The database's refusal, without the function name it leads with. */
export const refusal = (error) => (error?.message || "Something went wrong.").replace(/^[a-z_]+: /, "");
