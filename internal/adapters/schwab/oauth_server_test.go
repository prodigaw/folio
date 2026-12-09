package schwab

import "testing"

func TestExtractCodeFromManualInput(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "full loopback callback url with url-encoded @",
			raw:  "https://127.0.0.1:8443/callback?code=C0.b2F1dGgyLmJkYy5zY2h3YWIuY29t.abc%40&session=xyz&state=st1",
			want: "C0.b2F1dGgyLmJkYy5zY2h3YWIuY29t.abc@",
		},
		{
			name: "query string fragment",
			raw:  "?code=C0.test%40&session=xyz",
			want: "C0.test@",
		},
		{
			name: "code key value fragment",
			raw:  "code=C0.test2%40&state=st2",
			want: "C0.test2@",
		},
		{
			name: "raw url-encoded code",
			raw:  "C0.rawcode%40",
			want: "C0.rawcode@",
		},
		{
			name: "raw decoded code",
			raw:  "C0.rawcode@",
			want: "C0.rawcode@",
		},
		{
			name: "empty input",
			raw:  "   ",
			want: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ExtractCodeFromManualInput(tc.raw); got != tc.want {
				t.Fatalf("ExtractCodeFromManualInput(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}
