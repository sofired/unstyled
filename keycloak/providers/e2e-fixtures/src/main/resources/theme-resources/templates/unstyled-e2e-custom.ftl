<#import "template.ftl" as layout>
<@layout.registrationLayout; section>
    <#if section = "header">
        Unstyled e2e custom step
    <#elseif section = "form">
        <form id="unstyled-e2e-custom-form" action="${url.loginAction}" method="post">
            <input type="submit" id="unstyled-e2e-confirm" name="confirm" value="Confirm"/>
        </form>
    </#if>
</@layout.registrationLayout>
