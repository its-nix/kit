// A route that always fails, so the error-tracking step has one known issue to find.
export function GET() {
	throw new Error('nixkit error-tracking check');
}
