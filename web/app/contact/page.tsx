import type { Metadata } from "next";
import { Mail } from "lucide-react";
import { XAccountButton } from "@/components/XAccountButton";
import { CONTACT_EMAIL } from "@/lib/community";

export const metadata: Metadata = { title: "Contact | Football Heads" };

export default function ContactPage() {
  return <section className="contact-page">
    <p className="arena-eyebrow">Football Heads</p><h1>Contact</h1>
    <div className="contact-cards">
      <section className="contact-card" id="x-account">
        <h2>Contact us on X</h2><p>Reach out to @Football_Heads for questions and game updates.</p><XAccountButton label="Visit X" />
      </section>
      {CONTACT_EMAIL && <section className="contact-card">
        <Mail size={23} aria-hidden="true" /><h2>Contact us by email</h2><a className="arena-button" href={`mailto:${CONTACT_EMAIL}`}>Email us</a>
      </section>}
    </div>
  </section>;
}
