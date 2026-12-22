package main

import "testing"

func TestResolveCardPackAllowance(t *testing.T) {
	if _, ok := resolveCardPackAllowance("Supporter", 500); ok {
		t.Fatalf("Supporter ($5) should not receive free sponsored card packs")
	}
	if a, ok := resolveCardPackAllowance("Steward", 1500); !ok || a.PackSize != 50 || a.CooldownDays != 180 {
		t.Fatalf("unexpected Steward allowance: %+v, %v", a, ok)
	}
	if a, ok := resolveCardPackAllowance("Patron", 5000); !ok || a.PackSize != 100 || a.CooldownDays != 90 {
		t.Fatalf("unexpected Patron allowance: %+v, %v", a, ok)
	}
	if a, ok := resolveCardPackAllowance("Benefactor", 10000); !ok || a.PackSize != 100 || a.CooldownDays != 60 {
		t.Fatalf("unexpected Benefactor allowance: %+v, %v", a, ok)
	}
}

func TestValidateCardOrderRequest(t *testing.T) {
	base := cardOrderRequest{
		Edition:       "steward",
		RecipientName: "Jane Citizen",
		AddressLine1:  "123 Lotus Way",
		CityLocality:  "Austin",
		Region:        "TX",
		PostalCode:    "78701",
		Country:       "us",
	}
	clean, err := validateCardOrderRequest(base, "steward")
	if err != nil {
		t.Fatalf("expected valid order request, got %v", err)
	}
	if clean.Country != "US" {
		t.Fatalf("expected normalized country US, got %q", clean.Country)
	}

	// Steward cannot order Benefactor edition
	higher := base
	higher.Edition = "benefactor"
	if _, err := validateCardOrderRequest(higher, "steward"); err == nil {
		t.Fatalf("expected error ordering locked edition")
	}

	// Invalid country code
	badCountry := base
	badCountry.Country = "USA"
	if _, err := validateCardOrderRequest(badCountry, "steward"); err == nil {
		t.Fatalf("expected error for 3-letter country code")
	}
}
