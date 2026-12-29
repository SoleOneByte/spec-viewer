use std::sync::OnceLock;

use serde::Deserialize;
use syntect::highlighting::ThemeSet;
use syntect::html::{css_for_theme_with_class_style, ClassStyle, ClassedHTMLGenerator};
use syntect::parsing::{SyntaxReference, SyntaxSet};
use syntect::util::LinesWithEndings;

const CLASS_STYLE: ClassStyle = ClassStyle::SpacedPrefixed { prefix: "sy-" };

static SYNTAX_SET: OnceLock<SyntaxSet> = OnceLock::new();
static HIGHLIGHT_CSS: OnceLock<String> = OnceLock::new();

#[derive(Debug, Clone, Deserialize)]
pub struct CodeBlockInput {
    pub lang: String,
    pub code: String,
}

fn syntax_set() -> &'static SyntaxSet {
    SYNTAX_SET.get_or_init(SyntaxSet::load_defaults_newlines)
}

pub fn get_highlight_css() -> &'static str {
    HIGHLIGHT_CSS
        .get_or_init(|| {
            let themes = ThemeSet::load_defaults();
            let theme = themes
                .themes
                .get("base16-ocean.dark")
                .or_else(|| themes.themes.values().next());
            match theme {
                Some(t) => css_for_theme_with_class_style(t, CLASS_STYLE).unwrap_or_default(),
                None => String::new(),
            }
        })
        .as_str()
}

pub fn highlight_blocks(blocks: Vec<CodeBlockInput>) -> Vec<String> {
    let ss = syntax_set();
    blocks
        .into_iter()
        .map(|b| highlight_one(ss, &b.lang, &b.code))
        .collect()
}

fn highlight_one(ss: &SyntaxSet, lang: &str, code: &str) -> String {
    let syntax = resolve_syntax(ss, lang);
    let mut generator = ClassedHTMLGenerator::new_with_class_style(syntax, ss, CLASS_STYLE);
    for line in LinesWithEndings::from(code) {
        if generator.parse_html_for_line_which_includes_newline(line).is_err() {
            return html_escape(code);
        }
    }
    generator.finalize()
}

fn resolve_syntax<'a>(ss: &'a SyntaxSet, lang: &str) -> &'a SyntaxReference {
    let token = lang.trim().to_ascii_lowercase();
    if !token.is_empty() {
        if let Some(s) = ss.find_syntax_by_token(&token) {
            return s;
        }
        let alias = match token.as_str() {
            "ts" | "typescript" | "tsx" | "jsx" => Some("js"),
            "json5" | "jsonc" => Some("json"),
            "yml" => Some("yaml"),
            "zsh" | "shell" | "console" => Some("bash"),
            "mysql" | "postgres" | "postgresql" | "sqlite" => Some("sql"),
            "rs" => Some("rust"),
            "py" => Some("python"),
            "golang" => Some("go"),
            "md" => Some("markdown"),
            _ => None,
        };
        if let Some(a) = alias {
            if let Some(s) = ss.find_syntax_by_token(a) {
                return s;
            }
        }
    }
    ss.find_syntax_plain_text()
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_css_and_highlights_multiple_languages() {
        let css = get_highlight_css();
        assert!(css.contains(".sy-"));

        let out = highlight_blocks(vec![
            CodeBlockInput {
                lang: "rust".to_string(),
                code: "fn main() { let x = 42; }\n".to_string(),
            },
            CodeBlockInput {
                lang: "ts".to_string(),
                code: "const a: string = 'hello';\n".to_string(),
            },
            CodeBlockInput {
                lang: "unknown-lang".to_string(),
                code: "<tag>&</tag>".to_string(),
            },
        ]);

        assert_eq!(out.len(), 3);
        assert!(out[0].contains("sy-"));
        assert!(out[1].contains("sy-"));
        assert!(out[2].contains("&lt;tag&gt;&amp;&lt;/tag&gt;"));
    }
}
