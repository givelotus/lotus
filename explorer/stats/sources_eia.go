package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	eiaWorkbookURL   = "https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx"
	eiaMetadataURL   = "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_03"
	eiaWorkbookLimit = 512 << 10
	eiaXMLLimit      = 512 << 10
	eiaMetadataLimit = 256 << 10
	// EIA's web edge answers HTTP 403 to a client name it does not know unless
	// the name carries a contact URL in the "(+https://...)" form.
	eiaUserAgent = "LotusExplorer/reference-data/1 (+https://lotus.net)"
)

var (
	eiaPeriodPattern        = regexp.MustCompile(`^Total by End-Use Sector, [0-9]{4} - ([A-Za-z]+ [0-9]{4}) \(Cents per Kilowatthour\)$`)
	eiaReleasePeriodPattern = regexp.MustCompile(`Data for ([A-Za-z]+ [0-9]{4})</span>`)
	eiaReleaseDatePattern   = regexp.MustCompile(`Release Date:</span>\s*<span class="date">\s*([A-Za-z]+ [0-9]{1,2}, [0-9]{4})\s*</span>`)
	eiaYearPattern          = regexp.MustCompile(`^Year ([0-9]{4})$`)
	eiaFinalPattern         = regexp.MustCompile(`Values for ([0-9]{4}) and prior years are final\.`)
	eiaPreliminaryPattern   = regexp.MustCompile(`Values for ([0-9]{4}) are preliminary estimates`)
)

type workbookStrings struct {
	Items []struct {
		Text string `xml:"t"`
	} `xml:"si"`
}
type workbookStyles struct {
	CellXfs []struct {
		NumFmtID int `xml:"numFmtId,attr"`
	} `xml:"cellXfs>xf"`
}
type workbookSheet struct {
	Rows []struct {
		Cells []struct {
			Address string  `xml:"r,attr"`
			Type    string  `xml:"t,attr"`
			Value   string  `xml:"v"`
			Formula *string `xml:"f"`
			Style   string  `xml:"s,attr"`
		} `xml:"c"`
	} `xml:"sheetData>row"`
}

func boundedRead(r io.Reader, max int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, max+1))
	if err != nil || int64(len(b)) > max {
		return nil, errors.New("source response unreadable or oversized")
	}
	return b, nil
}

func readZipEntry(z *zip.Reader, name string) ([]byte, error) {
	var target *zip.File
	for _, f := range z.File {
		if f.Name == name {
			if target != nil {
				return nil, errors.New("duplicate workbook entry")
			}
			target = f
		}
	}
	if target == nil || target.UncompressedSize64 > eiaXMLLimit {
		return nil, errors.New("missing or oversized workbook XML")
	}
	r, err := target.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return boundedRead(r, eiaXMLLimit)
}

func parseEIARelease(metadata []byte) (time.Time, time.Time, error) {
	periods := eiaReleasePeriodPattern.FindAllSubmatch(metadata, -1)
	dates := eiaReleaseDatePattern.FindAllSubmatch(metadata, -1)
	if len(periods) != 1 || len(dates) != 2 {
		return time.Time{}, time.Time{}, errors.New("unexpected EIA release metadata")
	}
	period, err := time.Parse("January 2006", string(periods[0][1]))
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	release, err := time.Parse("January 2, 2006", string(dates[0][1]))
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	next, err := time.Parse("January 2, 2006", string(dates[1][1]))
	if err != nil || !next.After(release) || release.Before(period.AddDate(0, 1, 0)) {
		return time.Time{}, time.Time{}, errors.New("invalid EIA release dates")
	}
	return period, release, nil
}

// The workbook is an EIA structured publication, not arbitrary HTML/table
// scraping. Reject schema/heading drift, formulas in observed cells, missing
// periods, duplicate rows, contradictory units and future publication dates.
func parseEIAWorkbook(workbook, metadata []byte, retrieved time.Time) ([]sourceRecord, error) {
	if len(workbook) > eiaWorkbookLimit || len(metadata) > eiaMetadataLimit {
		return nil, errors.New("oversized EIA publication")
	}
	period, release, err := parseEIARelease(metadata)
	if err != nil {
		return nil, err
	}
	if release.After(retrieved.UTC().Truncate(24 * time.Hour)) {
		return nil, errors.New("future EIA release")
	}
	z, err := zip.NewReader(bytes.NewReader(workbook), int64(len(workbook)))
	if err != nil || len(z.File) > 32 {
		return nil, errors.New("invalid EIA workbook")
	}
	ssXML, err := readZipEntry(z, "xl/sharedStrings.xml")
	if err != nil {
		return nil, err
	}
	shXML, err := readZipEntry(z, "xl/worksheets/sheet1.xml")
	if err != nil {
		return nil, err
	}
	styleXML, err := readZipEntry(z, "xl/styles.xml")
	if err != nil {
		return nil, err
	}
	var ss workbookStrings
	var styles workbookStyles
	var sheet workbookSheet
	if xml.Unmarshal(ssXML, &ss) != nil || xml.Unmarshal(shXML, &sheet) != nil || xml.Unmarshal(styleXML, &styles) != nil || len(styles.CellXfs) > 100 || len(ss.Items) > 200 || len(sheet.Rows) > 200 {
		return nil, errors.New("invalid EIA workbook XML schema")
	}
	type row map[string]string
	rows := make([]row, 0, len(sheet.Rows))
	for _, r := range sheet.Rows {
		m := row{}
		for _, c := range r.Cells {
			if len(c.Address) < 2 || c.Address[0] < 'A' || c.Address[0] > 'F' || c.Formula != nil {
				if c.Value == "" && c.Formula == nil {
					continue
				}
				return nil, errors.New("unexpected workbook cell or formula")
			}
			col := c.Address[:1]
			if _, exists := m[col]; exists {
				return nil, errors.New("duplicate workbook cell")
			}
			v := c.Value
			if c.Type == "s" {
				n, e := strconv.Atoi(v)
				if e != nil || n < 0 || n >= len(ss.Items) {
					return nil, errors.New("invalid workbook string")
				}
				v = ss.Items[n].Text
			} else if c.Type != "" && c.Type != "n" {
				return nil, errors.New("unexpected workbook cell type")
			}
			m[col] = v
			if col == "D" && c.Type != "s" {
				i, e := strconv.Atoi(c.Style)
				if e == nil && i >= 0 && i < len(styles.CellXfs) {
					m["D:numfmt"] = strconv.Itoa(styles.CellXfs[i].NumFmtID)
				}
			}
		}
		rows = append(rows, m)
	}
	if len(rows) < 4 || rows[0]["A"] != "Table 5.3. Average Price of Electricity to Ultimate Customers:" || rows[2]["A"] != "Period" || rows[2]["B"] != "Residential" || rows[2]["C"] != "Commercial" || rows[2]["D"] != "Industrial" || rows[2]["E"] != "Transportation" || rows[2]["F"] != "All Sectors" {
		return nil, errors.New("EIA workbook headings changed")
	}
	title := eiaPeriodPattern.FindStringSubmatch(rows[1]["A"])
	if len(title) != 2 {
		return nil, errors.New("EIA workbook units/period changed")
	}
	bookPeriod, e := time.Parse("January 2006", title[1])
	if e != nil || !bookPeriod.Equal(period) {
		return nil, errors.New("EIA workbook and release metadata vintages disagree")
	}
	finalYear, preliminaryYear := 0, 0
	geography := false
	for _, item := range ss.Items {
		if strings.Contains(item.Text, "Geographic coverage is the 50 States and the District of Columbia.") {
			geography = true
		}
		if m := eiaFinalPattern.FindStringSubmatch(item.Text); len(m) == 2 {
			finalYear, _ = strconv.Atoi(m[1])
		}
		if m := eiaPreliminaryPattern.FindStringSubmatch(item.Text); len(m) == 2 {
			preliminaryYear, _ = strconv.Atoi(m[1])
		}
	}
	if !geography {
		return nil, errors.New("EIA workbook geographic scope changed")
	}
	monthMap := map[string]time.Month{"January": 1, "February": 2, "March": 3, "April": 4, "May": 5, "June": 6, "July": 7, "August": 8, "Sept": 9, "September": 9, "October": 10, "November": 11, "December": 12}
	var records []sourceRecord
	year := 0
	firstYear := 0
	seen := map[string]bool{}
	releaseDate := release.Format(dayLayout)
	workbookSHA, metaSHA := sha(workbook), sha(metadata)
	for _, r := range rows[3:] {
		label := r["A"]
		if label == "Year to Date" {
			break
		}
		if m := eiaYearPattern.FindStringSubmatch(label); len(m) == 2 {
			year, _ = strconv.Atoi(m[1])
			if firstYear == 0 {
				firstYear = year
			}
			continue
		}
		if year == 0 {
			continue
		}
		m, ok := monthMap[label]
		if !ok {
			return nil, errors.New("unexpected EIA monthly row label")
		}
		d := time.Date(year, m, 1, 0, 0, 0, 0, time.UTC)
		if year < 1900 || d.After(period) {
			return nil, errors.New("future or invalid EIA monthly period")
		}
		key := d.Format(dayLayout)
		if seen[key] {
			return nil, errors.New("duplicate EIA monthly period")
		}
		seen[key] = true
		rawNumber := r["D"]
		x, err := positiveDecimalRat(rawNumber)
		if err != nil || x.Cmp(big.NewRat(1000, 1)) >= 0 || r["D:numfmt"] != "2" {
			return nil, errors.New("missing or invalid US industrial electricity observation")
		}
		// XLSX numeric cells can have binary-double serialization debris, e.g.
		// 9.2899999999999991. Built-in Excel number format 2 means two decimal
		// places, matching the public table. Preserve the raw token but use
		// that published decimal, rejecting material precision/format changes.
		original := x.FloatString(2)
		published, err := positiveDecimalRat(original)
		if err != nil || new(big.Rat).Abs(new(big.Rat).Sub(x, published)).Cmp(big.NewRat(1, 1_000_000_000_000)) > 0 {
			return nil, errors.New("EIA cell precision disagrees with published number format")
		}
		// EIA reports cents/kWh; divide the published decimal by 100 exactly.
		status := "reported_status_unknown"
		if year <= finalYear {
			status = "reported_final"
		} else if year == preliminaryYear {
			status = "reported_preliminary"
		}
		record := sourceRecord{Series: sourceElectricity, SeriesID: electricityID, Kind: "industrial_retail", EffectiveFrom: key, EffectiveTo: strPtr(d.AddDate(0, 1, 0).Format(dayLayout)), PublishedAt: strPtr(releaseDate), FirstVerifiedAt: retrieved.UTC(), LastVerifiedAt: retrieved.UTC(), OriginalValue: original, OriginalUnit: "cents/kWh", SourceNumericToken: rawNumber, Value: normalizeDecimal(new(big.Rat).Quo(published, big.NewRat(100, 1)), 4), Unit: "USD/kWh", Region: "US (50 states and DC)", SourceURL: eiaWorkbookURL, ProvenanceURL: eiaMetadataURL, SourceRelease: releaseDate, SHA256: workbookSHA, ReleaseSHA256: metaSHA, Status: status}
		assignSourceID(&record)
		records = append(records, record)
	}
	if len(records) == 0 || firstYear < period.Year()-3 || firstYear > period.Year() || len(records) > 48 {
		return nil, errors.New("incomplete EIA monthly release")
	}
	sort.Slice(records, func(i, j int) bool { return records[i].EffectiveFrom < records[j].EffectiveFrom })
	for i, d := 0, time.Date(firstYear, 1, 1, 0, 0, 0, 0, time.UTC); !d.After(period); i, d = i+1, d.AddDate(0, 1, 0) {
		if i >= len(records) || records[i].EffectiveFrom != d.Format(dayLayout) {
			return nil, errors.New("EIA monthly series has a gap")
		}
	}
	if records[len(records)-1].EffectiveFrom != period.Format(dayLayout) {
		return nil, errors.New("EIA workbook missing latest release month")
	}
	return records, nil
}

func fetchSource(ctx context.Context, client *http.Client, url string, max int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", eiaUserAgent)
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("EIA request failed")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("EIA returned HTTP %d", res.StatusCode)
	}
	if res.ContentLength > max {
		return nil, errors.New("oversized EIA response")
	}
	return boundedRead(res.Body, max)
}

func retrieveEIA(ctx context.Context, client *http.Client, clock func() time.Time) ([]sourceRecord, error) {
	workbook, err := fetchSource(ctx, client, eiaWorkbookURL, eiaWorkbookLimit)
	if err != nil {
		return nil, err
	}
	metadata, err := fetchSource(ctx, client, eiaMetadataURL, eiaMetadataLimit)
	if err != nil {
		return nil, err
	}
	return parseEIAWorkbook(workbook, metadata, clock())
}
