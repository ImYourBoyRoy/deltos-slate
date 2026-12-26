//! Show a number the way its spreadsheet format does: dates, percentages,
//! currencies, thousands separators and leading zeros. Formats with parts this
//! does not know fall back to the plain number.

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
/// 9999-12-31, the last day a spreadsheet knows.
const LAST_DAY: f64 = 2_958_466.0;

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Literal(String),
    /// `0`, `#` or `?`.
    Digit(char),
    Point,
    Comma,
    Percent,
    /// A run of one date letter, lower case.
    Date(char, usize),
    /// `[h]`, `[m]` or `[s]`.
    Elapsed(char),
    AmPm,
    Exponent(bool),
    Text,
}

/// Year, month, day, weekday (0 is Sunday), and seconds since midnight.
fn calendar(serial: f64) -> (i64, usize, u32, usize, f64) {
    let mut days = serial.floor() as i64;
    let mut seconds = ((serial - serial.floor()) * 86_400.0 * 1000.0).round() / 1000.0;
    if seconds >= 86_400.0 {
        seconds -= 86_400.0;
        days += 1;
    }
    // Spreadsheets count a 29 February 1900 that never was.
    let since_1970 = days - if days < 60 { 25_568 } else { 25_569 };
    // Civil date from a day count (Howard Hinnant's algorithm).
    let shifted = since_1970 + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let day_of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    } as usize;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    let weekday = (since_1970 + 4).rem_euclid(7) as usize;
    (year, month, day, weekday, seconds)
}

/// A date and time in the form that means the same everywhere.
pub fn iso(serial: f64) -> String {
    let (year, month, day, _, seconds) = calendar(serial);
    let clock = clock(seconds);
    if serial < 1.0 {
        clock
    } else if seconds < 1.0 {
        format!("{year:04}-{month:02}-{day:02}")
    } else {
        format!("{year:04}-{month:02}-{day:02} {clock}")
    }
}

fn clock(seconds: f64) -> String {
    let seconds = seconds.floor() as u64;
    let (hours, minutes, rest) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if rest == 0 {
        format!("{hours:02}:{minutes:02}")
    } else {
        format!("{hours:02}:{minutes:02}:{rest:02}")
    }
}

/// A plain number: no noise from binary fractions, no endless digits.
pub fn general(value: f64) -> String {
    if !value.is_finite() {
        return String::new();
    }
    if value == 0.0 {
        return "0".into();
    }
    let rounded: f64 = format!("{value:.14e}").parse().unwrap_or(value);
    let size = rounded.abs();
    if (1e-9..1e15).contains(&size) {
        format!("{rounded}")
    } else {
        format!("{rounded:E}")
    }
}

fn sections(code: &str) -> Vec<String> {
    let mut sections = vec![String::new()];
    let mut quoted = false;
    let mut skip = false;
    for character in code.chars() {
        if character == ';' && !quoted && !skip {
            sections.push(String::new());
            continue;
        }
        if skip {
            skip = false;
        } else if character == '"' {
            quoted = !quoted;
        } else if matches!(character, '\\' | '_' | '*') && !quoted {
            skip = true;
        }
        if let Some(last) = sections.last_mut() {
            last.push(character);
        }
    }
    sections
}

/// `None` for a section with parts that are not understood.
fn tokens(section: &str) -> Option<Vec<Token>> {
    let mut tokens: Vec<Token> = Vec::new();
    let literal = |tokens: &mut Vec<Token>, text: &str| {
        if let Some(Token::Literal(last)) = tokens.last_mut() {
            last.push_str(text);
        } else if !text.is_empty() {
            tokens.push(Token::Literal(text.to_owned()));
        }
    };
    let characters: Vec<char> = section.chars().collect();
    let mut at = 0;
    while at < characters.len() {
        let character = characters[at];
        at += 1;
        match character {
            '"' => {
                let end = characters[at..].iter().position(|next| *next == '"')?;
                let text: String = characters[at..at + end].iter().collect();
                literal(&mut tokens, &text);
                at += end + 1;
            }
            '\\' => {
                literal(&mut tokens, &characters.get(at)?.to_string());
                at += 1;
            }
            // Space as wide as, or filled with, the next character.
            '_' | '*' => at += 1,
            '[' => {
                let end = characters[at..].iter().position(|next| *next == ']')?;
                let inside: String = characters[at..at + end].iter().collect();
                at += end + 1;
                let lower = inside.to_ascii_lowercase();
                if let Some(currency) = inside.strip_prefix('$') {
                    literal(&mut tokens, currency.split('-').next().unwrap_or_default());
                } else if let Some(unit) = lower
                    .chars()
                    .next()
                    .filter(|unit| lower.chars().all(|next| next == *unit))
                    .filter(|unit| matches!(unit, 'h' | 'm' | 's'))
                {
                    tokens.push(Token::Elapsed(unit));
                } else if lower.starts_with(['<', '>', '=']) {
                    return None;
                }
            }
            '0' | '#' | '?' => tokens.push(Token::Digit(character)),
            '.' => tokens.push(Token::Point),
            ',' => tokens.push(Token::Comma),
            '%' => tokens.push(Token::Percent),
            '@' => tokens.push(Token::Text),
            '/' if tokens
                .iter()
                .any(|token| matches!(token, Token::Digit('?' | '#')))
                && characters
                    .get(at)
                    .is_some_and(|next| matches!(next, '?' | '#' | '1'..='9')) =>
            {
                return None;
            }
            'E' if matches!(characters.get(at), Some('+' | '-')) => {
                tokens.push(Token::Exponent(characters[at] == '+'));
                at += 1;
            }
            'A' | 'a' => {
                let rest: String = characters[at - 1..]
                    .iter()
                    .collect::<String>()
                    .to_ascii_uppercase();
                if rest.starts_with("AM/PM") {
                    at += 4;
                } else if rest.starts_with("A/P") {
                    at += 2;
                } else {
                    return None;
                }
                tokens.push(Token::AmPm);
            }
            'y' | 'Y' | 'm' | 'M' | 'd' | 'D' | 'h' | 'H' | 's' | 'S' => {
                let unit = character.to_ascii_lowercase();
                match tokens.last_mut() {
                    Some(Token::Date(last, count)) if *last == unit => *count += 1,
                    _ => tokens.push(Token::Date(unit, 1)),
                }
            }
            other if other.is_ascii_alphabetic() => return None,
            other => literal(&mut tokens, &other.to_string()),
        }
    }
    Some(tokens)
}

fn date(serial: f64, tokens: &[Token]) -> String {
    let (year, month, day, weekday, exact) = calendar(serial);
    let decimals = tokens
        .iter()
        .skip_while(|token| **token != Token::Point)
        .skip(1)
        .take_while(|token| matches!(token, Token::Digit(_)))
        .count();
    let seconds = if decimals == 0 {
        // The same rounding a spreadsheet shows.
        (exact + 1e-4).floor()
    } else {
        exact
    };
    let hours = (seconds / 3600.0).floor() as u64;
    let minutes = (seconds / 60.0).floor() as u64 % 60;
    let half_day = tokens.contains(&Token::AmPm);
    let units: Vec<Option<char>> = tokens
        .iter()
        .map(|token| match token {
            Token::Date(unit, _) | Token::Elapsed(unit) => Some(*unit),
            _ => None,
        })
        .collect();
    let mut out = String::new();
    let mut after_point = false;
    for (index, token) in tokens.iter().enumerate() {
        match token {
            Token::Literal(text) => out.push_str(text),
            Token::Comma => out.push(','),
            Token::Point if decimals > 0 => {
                let fraction = format!("{:.*}", decimals, seconds.fract());
                out.push_str(fraction.trim_start_matches(['0', '1']));
                after_point = true;
            }
            Token::Point => out.push('.'),
            Token::Digit(digit) if !after_point => out.push(*digit),
            Token::AmPm => out.push_str(if hours < 12 { "AM" } else { "PM" }),
            Token::Elapsed(unit) => {
                let total = (serial * 86_400.0).round();
                let count = match unit {
                    'h' => total / 3600.0,
                    'm' => total / 60.0,
                    _ => total,
                };
                out.push_str(&format!("{}", count.floor() as i64));
            }
            Token::Date(unit, count) => {
                // `m` is minutes after hours or before seconds.
                let near = |found: Option<&char>, wanted: char| found == Some(&wanted);
                let is_minutes = *unit == 'm'
                    && (near(units[..index].iter().rev().flatten().next(), 'h')
                        || near(units[index + 1..].iter().flatten().next(), 's'));
                let clock_hours = match hours {
                    hours if !half_day => hours,
                    hours if hours % 12 == 0 => 12,
                    hours => hours % 12,
                };
                let number = match unit {
                    'y' if *count <= 2 => {
                        out.push_str(&format!("{:02}", year.rem_euclid(100)));
                        continue;
                    }
                    'y' => {
                        out.push_str(&format!("{year:04}"));
                        continue;
                    }
                    'm' if !is_minutes && *count >= 3 => {
                        let name = MONTHS[month - 1];
                        out.push_str(match count {
                            3 => &name[..3],
                            5 => &name[..1],
                            _ => name,
                        });
                        continue;
                    }
                    'd' if *count >= 3 => {
                        let name = DAYS[weekday];
                        out.push_str(if *count == 3 { &name[..3] } else { name });
                        continue;
                    }
                    'm' if is_minutes => minutes,
                    'm' => month as u64,
                    'd' => u64::from(day),
                    'h' => clock_hours,
                    _ => seconds as u64 % 60,
                };
                out.push_str(&if *count >= 2 {
                    format!("{number:02}")
                } else {
                    number.to_string()
                });
            }
            _ => {}
        }
    }
    out
}

fn round(value: f64, decimals: usize) -> String {
    let scale = 10_f64.powi(decimals as i32);
    let scaled = value * scale;
    let value = if scaled < 1e15 {
        (scaled * (1.0 + 1e-15)).round() / scale
    } else {
        value
    };
    format!("{value:.decimals$}")
}

/// `value` is not negative.
fn number(value: f64, tokens: &[Token]) -> Option<String> {
    let is_digit = |token: &Token| matches!(token, Token::Digit(_));
    let first = tokens.iter().position(is_digit)?;
    let last = tokens.iter().rposition(is_digit)?;
    let point = tokens.iter().position(|token| *token == Token::Point);
    let exponent = tokens
        .iter()
        .position(|token| matches!(token, Token::Exponent(_)));
    let whole_end = point.or(exponent).unwrap_or(last + 1).max(first);
    let decimals_end = exponent.unwrap_or(last + 1);
    let decimals: Vec<char> = point.map_or_else(Vec::new, |point| {
        tokens[point..decimals_end.max(point)]
            .iter()
            .filter_map(|token| match token {
                Token::Digit(digit) => Some(*digit),
                _ => None,
            })
            .collect()
    });
    let mut value = value;
    for token in tokens {
        if *token == Token::Percent {
            value *= 100.0;
        }
    }
    let last_whole = tokens[..whole_end].iter().rposition(is_digit);
    let grouped = last_whole.is_some_and(|last| tokens[first..last].contains(&Token::Comma));
    // Commas right after the digits divide by a thousand each.
    let after = last_whole.map_or(whole_end, |last| last + 1);
    let scaling = |from: usize| {
        tokens[from..]
            .iter()
            .take_while(|token| **token == Token::Comma)
            .count()
    };
    for _ in 0..scaling(after) + point.map_or(0, |_| scaling(last + 1)) {
        value /= 1000.0;
    }
    let mut power = 0;
    if exponent.is_some() && value != 0.0 {
        let step = tokens[..whole_end]
            .iter()
            .filter(|token| is_digit(token))
            .count()
            .max(1) as i32;
        power = value.log10().floor() as i32;
        power = power.div_euclid(step) * step;
        value /= 10_f64.powi(power);
        if round(value, decimals.len()).parse::<f64>().ok()? >= 10_f64.powi(step) {
            value /= 10_f64.powi(step);
            power += step;
        }
    }
    let text = round(value, decimals.len());
    let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let whole = if whole == "0" { "" } else { whole };

    // Digits fill the places from the right; the leftmost place takes the rest.
    let mut digits: Vec<char> = whole.chars().collect();
    let mut left: Vec<char> = Vec::new();
    let mut placed = 0;
    for (index, token) in tokens[first..whole_end].iter().enumerate().rev() {
        match token {
            Token::Digit(place) => {
                let mut put = |digit: char, left: &mut Vec<char>| {
                    if grouped && placed > 0 && placed % 3 == 0 {
                        left.push(',');
                    }
                    left.push(digit);
                    placed += 1;
                };
                match digits.pop() {
                    Some(digit) => put(digit, &mut left),
                    None if *place == '0' => put('0', &mut left),
                    None => {}
                }
                if index == 0 {
                    while let Some(digit) = digits.pop() {
                        put(digit, &mut left);
                    }
                }
            }
            Token::Literal(text) => {
                let wanted =
                    !digits.is_empty() || tokens[first..first + index].contains(&Token::Digit('0'));
                if wanted {
                    left.extend(text.chars().rev());
                }
            }
            _ => {}
        }
    }
    let mut out: String = left.iter().rev().collect();
    let mut fraction = fraction.to_owned();
    while fraction.ends_with('0') && decimals.get(fraction.len() - 1).is_some_and(|p| *p != '0') {
        fraction.pop();
    }
    if !fraction.is_empty() {
        if out.is_empty() {
            out.push('0');
        }
        out.push('.');
        out.push_str(&fraction);
    }
    if let Some(Token::Exponent(plus)) = exponent.map(|at| &tokens[at]) {
        let places = tokens[decimals_end..=last]
            .iter()
            .filter(|token| is_digit(token))
            .count();
        let sign = match power {
            power if power < 0 => "-",
            _ if *plus => "+",
            _ => "",
        };
        out.push_str(&format!("E{sign}{:0places$}", power.abs()));
    }
    if out.is_empty() {
        out.push('0');
    }
    let side = |tokens: &[Token]| {
        tokens
            .iter()
            .map(|token| match token {
                Token::Literal(text) => text.as_str(),
                Token::Percent => "%",
                _ => "",
            })
            .collect::<String>()
    };
    let end = last.max(whole_end.saturating_sub(1)) + 1;
    Some(format!(
        "{}{out}{}",
        side(&tokens[..first]),
        side(&tokens[end.min(tokens.len())..])
    ))
}

/// `value` as the format `code` shows it. `iso_date` is for the formats whose
/// order of day and month depends on the computer.
pub fn format(value: f64, code: &str, iso_date: bool, from_1904: bool) -> String {
    let sections = sections(code);
    let (section, sign, value) = match sections.len() {
        0 | 1 => (0, value < 0.0, value.abs()),
        count if value == 0.0 && count > 2 => (2, false, 0.0),
        _ if value < 0.0 => (1, false, value.abs()),
        _ => (0, false, value),
    };
    let section = &sections[section];
    let signed = if sign { -value } else { value };
    let trimmed = section.trim();
    if trimmed.is_empty() && sections.len() > 1 {
        return String::new(); // `;;;` hides the value.
    }
    if trimmed.eq_ignore_ascii_case("general") || trimmed.is_empty() {
        return general(signed);
    }
    let Some(tokens) = tokens(section) else {
        return general(signed);
    };
    let is_date = tokens
        .iter()
        .any(|token| matches!(token, Token::Date(..) | Token::Elapsed(_)));
    if is_date {
        let serial = signed + if from_1904 { 1462.0 } else { 0.0 };
        if !(0.0..LAST_DAY).contains(&serial) {
            return general(signed);
        }
        if iso_date {
            return iso(serial);
        }
        return date(serial, &tokens).trim().to_owned();
    }
    if !tokens.iter().any(|token| matches!(token, Token::Digit(_))) {
        if tokens.contains(&Token::Text) {
            return general(signed);
        }
        // Only words, such as "-" for zero.
        return tokens
            .iter()
            .map(|token| match token {
                Token::Literal(text) => text.as_str(),
                Token::Percent => "%",
                _ => "",
            })
            .collect::<String>()
            .trim()
            .to_owned();
    }
    let Some(text) = number(value, &tokens) else {
        return general(signed);
    };
    let text = text.trim().to_owned();
    if sign && text.contains(|character: char| ('1'..='9').contains(&character)) {
        format!("-{text}")
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_look_like_they_do_in_the_sheet() {
        for (value, code, expected) in [
            (0.256, "0%", "26%"),
            (0.2567, "0.00%", "25.67%"),
            (1234.5, "#,##0.00", "1,234.50"),
            (
                -1234.5,
                "\"$\"#,##0.00_);[Red]\\(\"$\"#,##0.00\\)",
                "($1,234.50)",
            ),
            (1_234_567.0, "#,##0", "1,234,567"),
            (5.0, "[$€-407] #,##0.00", "€ 5.00"),
            (12.0, "#,##0.00\\ [$€-1]", "12.00 €"),
            (7.0, "00000", "00007"),
            (5_551_234_567.0, "(000) 000-0000", "(555) 123-4567"),
            (0.5, "#.##", "0.5"),
            (3.0, "0.0#", "3.0"),
            (1_500_000.0, "0.0,,\"M\"", "1.5M"),
            (12345.0, "0.00E+00", "1.23E+04"),
            (99999.0, "0.00E+00", "1.00E+05"),
            (0.0, "_(* #,##0_);_(* (#,##0);_(* \"-\"_);_(@_)", "-"),
            (-0.001, "0.00", "0.00"),
            (0.1 + 0.2, "General", "0.3"),
            (2.5, "0", "3"),
            (1.005, "0.00", "1.01"),
            (42.0, "@", "42"),
            (0.75, "# ?/?", "0.75"),
            (3.0, "0 \"pcs\"", "3 pcs"),
            (1e20, "General", "1E20"),
        ] {
            assert_eq!(
                format(value, code, false, false),
                expected,
                "{value} {code}"
            );
        }
    }

    #[test]
    fn dates_and_times_are_never_serial_numbers() {
        for (value, code, expected) in [
            (46_086.0, "yyyy-mm-dd", "2026-03-05"),
            (46_086.0, "d-mmm-yy", "5-Mar-26"),
            (46_086.0, "dddd, mmmm d, yyyy", "Thursday, March 5, 2026"),
            (46_086.562_5, "d.m.yyyy h:mm", "5.3.2026 13:30"),
            (0.5625, "h:mm AM/PM", "1:30 PM"),
            (0.0, "h:mm AM/PM", "12:00 AM"),
            (1.5, "[h]:mm", "36:00"),
            (0.000_011_574, "mm:ss.0", "00:01.0"),
            (59.0, "yyyy-mm-dd", "1900-02-28"),
            (61.0, "yyyy-mm-dd", "1900-03-01"),
            (-5.0, "yyyy-mm-dd", "-5"),
        ] {
            assert_eq!(
                format(value, code, false, false),
                expected,
                "{value} {code}"
            );
        }
        assert_eq!(format(46_086.0, "mm-dd-yy", true, false), "2026-03-05");
        assert_eq!(format(44_624.0, "yyyy-mm-dd", false, true), "2026-03-05");
        assert_eq!(iso(46_086.75), "2026-03-05 18:00");
        assert_eq!(iso(0.25), "06:00");
    }

    #[test]
    fn odd_formats_do_not_panic() {
        for code in [
            "", ";", ";;;", "\"", "\\", "[", "[]", "_", "*", ".", ",", "0.", ".0", "E+", "0E+0",
            "#,", "%", "[>5]0;0", "aaa", "?", "0;", "é0é", "[$]0", "[hh]", "0/0", "#,#", "0.0,",
        ] {
            for value in [
                0.0,
                1.0,
                -1.0,
                0.5,
                1e300,
                -1e300,
                12345.678,
                f64::NAN,
                f64::INFINITY,
            ] {
                format(value, code, false, false);
            }
        }
    }
}
